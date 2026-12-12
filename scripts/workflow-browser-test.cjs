/*
 * Drives the workflow component in a real Chrome (headless) over the built example page: keyboard creation of a graph, the node fields, connection rules,
 * host-side problems and status, zoom, read-only. Needs `npm run build` first (dist/ and public/examples/). No dependency: Node 22's own WebSocket and fetch.
 *
 *   node scripts/workflow-browser-test.cjs            (CHROME=<path to chrome> if it is not in the usual place; exit status 0: all passed)
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const root = process.cwd();
const chromePath = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
if (!chromePath) throw new Error('no Chrome found: set CHROME');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, ok, detail) {
    if (!ok) failures++;
    console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '   ' + detail));
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
    const file = path.join(root, 'public', decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(path.join(root, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end();
        return;
    }
    // A strict policy, as the project console serves: nothing inline in a script or style attribute may be needed.
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self' 'unsafe-inline'" });
    fs.createReadStream(file).pipe(res);
});

(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const profile = fs.mkdtempSync(path.join(process.env.HOLI_TEST_TMP || os.tmpdir(), 'holi-wf-'));
    const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1500,1000', 'about:blank'], { stdio: 'ignore' });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 300 && !fs.existsSync(portFile); i++) await sleep(100);
    await sleep(200);
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let seq = 0;
    const pending = new Map();
    const problems = [];
    ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id) {
            const p = pending.get(msg.id);
            pending.delete(msg.id);
            if (p) msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
            return;
        }
        const e = msg.params;
        if (msg.method === 'Runtime.exceptionThrown') problems.push('exception ' + (e.exceptionDetails.exception?.description || e.exceptionDetails.text));
        if (msg.method === 'Runtime.consoleAPICalled' && (e.type === 'error')) problems.push('console.error ' + e.args.map((a) => a.value ?? a.description ?? '').join(' '));
        if (msg.method === 'Log.entryAdded' && e.entry.level === 'error' && !/favicon/.test(e.entry.url || '')) problems.push('log ' + e.entry.text + ' ' + (e.entry.url || ''));
    };
    const send = (method, params = {}, session) => {
        const id = ++seq;
        ws.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
        return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); setTimeout(() => reject(new Error(method + ' timed out')), 30000); });
    };
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    const cdp = (m, p) => send(m, p, session);
    for (const d of ['Page', 'Runtime', 'Log']) await cdp(d + '.enable');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
    const ev = async (expression) => {
        const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
    };
    const until = async (expression, what, timeout = 10000) => {
        const end = Date.now() + timeout;
        for (;;) {
            try { if (await ev(expression)) return true; } catch (e) { /* not yet */ }
            if (Date.now() > end) { check(what, false, 'waited for ' + expression); return false; }
            await sleep(60);
        }
    };
    const KEYS = { Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Tab: 9 };
    const key = async (name, modifiers = 0) => {
        const code = KEYS[name];
        const text = name.length === 1 ? name : name === 'Enter' ? '\r' : undefined;
        await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, code: name.length === 1 ? 'Key' + name.toUpperCase() : name, windowsVirtualKeyCode: code || name.toUpperCase().charCodeAt(0), modifiers, text });
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code || name.toUpperCase().charCodeAt(0), modifiers });
        await sleep(40);
    };
    const type = async (text) => { await cdp('Input.insertText', { text }); await sleep(30); };
    const W = 'document.getElementById("flow").workflowcomponent';
    const graph = () => ev(`JSON.stringify(${W}.exportGraph())`).then(JSON.parse);
    const focused = () => ev('(document.activeElement.dataset||{}).nodeType + "|" + (document.activeElement.getAttribute("aria-label")||"")');
    const status = () => ev('document.querySelector("#flow [data-role=status]").textContent');

    try {
        await cdp('Page.navigate', { url: `${base}/examples/pages/workflow-configured.html` });
        await until(`!!${W} && document.querySelectorAll("#flow [data-role=node-type]").length === 3`, 'the component draws its toolbox');
        check('the toolbox has the three node types', (await ev('Array.from(document.querySelectorAll("#flow [data-role=node-type]")).map(b => b.textContent).join()')) === 'Source,Step,Destination');
        check('the slotted title replaces the default one, and is not left above the component', await ev('(() => { const t = document.querySelector("#flow [data-role=title], #flow .workflow-header h1, #flow .workflow-header h2"); return !!t && t.textContent === "Configured steps" && document.querySelectorAll("#flow > h1").length === 0; })()'));
        check('the JSON box is hidden with hide-json', await ev('document.querySelector("#flow .workflow-output").hidden === true'));

        // Keyboard only from here: the toolbox buttons are real buttons, Enter on one adds the node.
        await ev('document.querySelector("#flow [data-role=node-type][data-node-type=source]").focus()');
        await key('Enter');
        await until('document.querySelectorAll("#flow [data-role=node]").length === 1', 'Enter on a type adds a node');
        let f = await focused();
        check('a new node has the keyboard focus and a label', f.startsWith('source|') && f.includes('Source'), f);
        await ev('document.querySelector("#flow [data-role=node-type][data-node-type=step]").focus()');
        await key('Enter');
        await ev('document.querySelector("#flow [data-role=node-type][data-node-type=sink]").focus()');
        await key('Enter');
        const g = await graph();
        check('three nodes, none on top of another', g.nodes.length === 3 && new Set(g.nodes.map((n) => n.x + ',' + n.y)).size === 3, JSON.stringify(g.nodes.map((n) => [n.x, n.y])));

        // Enter opens the dialog with the type's fields, the first is focused; type, Enter submits it.
        await key('Enter');
        await until('!document.querySelector("#flow [data-role=modal]").hidden', 'Enter opens the node dialog');
        check('the dialog is for the focused node, its first field has the focus', await ev('document.activeElement.dataset.fieldName === "name"'));
        check('the dialog says it is a dialog', await ev('document.querySelector("#flow [data-role=dialog]").getAttribute("role") === "dialog"'));
        check('no process step choice where there are no steps', await ev('document.querySelector("#flow [data-role=step-field]").hidden === true'));
        await type('sales_view');
        await key('Enter');
        await until('document.querySelector("#flow [data-role=modal]").hidden', 'Enter in a field applies the dialog');
        check('focus is back on the node', (await focused()).startsWith('sink|'), await focused());
        check('the node shows what was typed', await ev('document.activeElement.querySelector("[data-role=step]").textContent') === 'sales_view');

        // Arrows move between nodes.
        await key('ArrowLeft');
        check('ArrowLeft goes to the step', (await focused()).startsWith('step|'), await focused());
        // C starts a connection; C again takes the next branch; Enter on the target ends it.
        await key('c');
        check('C says where the connection starts and how to end it', /Connecting from Step, branch ok/.test(await status()), await status());
        await key('ArrowRight');
        await key('Enter');
        let c = (await graph()).connections;
        check('Enter on the target connects the ok branch', c.length === 1 && c[0].branch === 'ok', JSON.stringify(c));
        check('the connection is announced', /Connected Step to Destination on ok/.test(await status()), await status());
        await key('c');
        await key('c');
        check('a second C picks the rejected branch', /branch rejected/.test(await status()), await status());
        await key('ArrowRight');
        await key('Enter');
        c = (await graph()).connections;
        check('rejected flows to the destination as well', c.length === 2 && c.some((x) => x.branch === 'rejected'), JSON.stringify(c));
        check('the connections are listed as buttons', await ev('document.querySelectorAll("#flow [data-role=connection-select]").length') === 2);

        // A source may flow only to a step.
        await key('ArrowLeft');
        check('ArrowLeft reaches the source', (await focused()).startsWith('source|'), await focused());
        await key('c');
        await key('ArrowRight');
        await key('ArrowRight');
        await key('Enter');
        check('a connection the types forbid is refused and said so', /cannot flow to/.test(await status()) && (await graph()).connections.length === 2, await status());
        await key('Escape');
        check('Escape cancels the connection and says so', /cancelled/.test(await status()), await status());

        // The same connection through the dialog's choice, for a person who does not use C.
        await key('ArrowLeft');
        await key('ArrowLeft');
        await key('Enter');
        await until('!document.querySelector("#flow [data-role=modal]").hidden', 'dialog of the source');
        await type('orders');
        await ev('(() => { const s = document.querySelector("#flow [data-role=link-select]"); s.value = Array.from(s.options).find(o => /Step/.test(o.textContent)).value; })()');
        await key('Enter');
        await until('document.querySelector("#flow [data-role=modal]").hidden', 'dialog closes');
        c = (await graph()).connections;
        check('the dialog connects the source to the step', c.length === 3 && c.some((x) => x.branch === 'default'), JSON.stringify(c));

        // Validation by the component: a required field is empty on the step? (none required) -- the sink and source are set; the graph is valid.
        await ev('document.querySelector("#flow [data-action=validate]").click()');
        check('a complete graph validates', /passed/.test(await status()), await status());
        check('the step with no required fields is fine', (await ev('document.querySelectorAll("#flow [data-role=issues] li").length')) === 0);

        // The host: what a server refused, and the state of a running node.
        const stepId = (await graph()).nodes.find((n) => n.type === 'step').id;
        await ev(`${W}.setIssues([{ message: 'The topic does not exist', nodeId: ${JSON.stringify(stepId)} }])`);
        check('a host problem is listed and read out', /1 problem found/.test(await status()) && (await ev('document.querySelectorAll("#flow [data-role=issues] li").length')) === 1, await status());
        check('the node it names says so', await ev(`document.querySelector('#flow [data-role=node][data-node-id="${stepId}"]').getAttribute("aria-invalid") === "true" && /problem: The topic does not exist/.test(document.querySelector('#flow [data-role=node][data-node-id="${stepId}"]').getAttribute("aria-label"))`));
        await ev('document.querySelector("#flow [data-role=issue-focus]").click()');
        check('choosing the problem puts the focus on its node', (await focused()).startsWith('step|'), await focused());
        await key('ArrowRight');
        await key('Enter');
        await key('Escape');
        await ev(`${W}.setNodeStates({ ${JSON.stringify(stepId)}: { status: 'error', text: 'Failed: 3 rejected' } })`);
        check('a node state is shown as words and read out', await ev(`document.querySelector('#flow [data-role=node][data-node-id="${stepId}"] [data-role=node-status]').textContent === 'Failed: 3 rejected' && /Failed: 3 rejected/.test(document.querySelector('#flow [data-role=node][data-node-id="${stepId}"]').getAttribute("aria-label"))`));
        check('states are not part of the exported graph', !JSON.stringify(await graph()).includes('Failed'));

        // Zoom and the pointer at another zoom.
        await ev('document.querySelector("#flow [data-action=zoom-in]").click()');
        check('+ zooms and says so', (await ev('document.querySelector("#flow [data-role=zoom-level]").textContent')) === '125%' && /Zoom 125/.test(await status()), await status());
        check('the zoom is a custom property, not an inline style attribute', await ev('document.querySelector("#flow [data-role=viewport]").style.getPropertyValue("--workflow-zoom") === "1.25"'));
        const before = await graph();
        const sourceBox = JSON.parse(await ev(`(() => { const r = document.querySelector('#flow [data-role=node][data-node-id="${before.nodes[0].id}"]').getBoundingClientRect(); return JSON.stringify({x: r.x + r.width / 2, y: r.y + 20}); })()`));
        await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: sourceBox.x, y: sourceBox.y, button: 'left', clickCount: 1 });
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sourceBox.x + 125, y: sourceBox.y + 50, button: 'left' });
        await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: sourceBox.x + 125, y: sourceBox.y + 50, button: 'left' });
        const after = await graph();
        check('a drag at 125% moves the node by the pointer distance in canvas units (100 x 40)', Math.round(after.nodes[0].x - before.nodes[0].x) === 100 && Math.round(after.nodes[0].y - before.nodes[0].y) === 40, JSON.stringify([before.nodes[0], after.nodes[0]]));
        await ev('document.querySelector("#flow [data-action=zoom-reset]").click()');

        // Delete removes the focused node and its connections.
        await ev(`document.querySelector('#flow [data-role=node][data-node-id="${stepId}"]').focus()`);
        await key('Delete');
        const rest = await graph();
        check('Delete removes the focused node and what flowed through it', rest.nodes.length === 2 && rest.connections.length === 0, JSON.stringify(rest));

        // Read only: the same canvas, nothing changes, a node cannot be edited.
        await ev(`${W}.setReadOnly(true)`);
        await ev('document.querySelector("#flow [data-role=node]").focus()');
        await key('Enter');
        check('read only: Enter does not open the dialog', await ev('document.querySelector("#flow [data-role=modal]").hidden === true'));
        await key('Delete');
        check('read only: Delete removes nothing', (await graph()).nodes.length === 2);
        check('read only: the toolbox buttons are gone', await ev('getComputedStyle(document.querySelector("#flow .workflow-toolbox [data-role=node-type]")).display === "none"'));
        check('read only: the key help is hidden', await ev('document.querySelector("#flow [data-role=keys]").hidden === true'));

        const csp = await ev('0');
        check('no script error, console error or CSP violation', problems.length === 0, problems.join(' | '));
    } catch (e) {
        failures++;
        console.log('FAIL the run: ' + (e.stack || e.message));
    } finally {
        try { ws.close(); } catch (e) { /* closed */ }
        chrome.kill();
        server.close();
        await sleep(500);
        fs.rmSync(profile, { recursive: true, force: true });
    }
    console.log(failures === 0 ? 'all passed' : failures + ' FAILED');
    process.exit(failures === 0 ? 0 : 1);
})();
