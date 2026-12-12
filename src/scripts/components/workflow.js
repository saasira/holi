import { Component } from './component.js';
import { TemplateRegistry } from '../utils/template_registry.js';

const NODE_SIZE = { width: 210, height: 118 };

class WorkflowComponent extends Component {
    static get selector() {
        return 'workflow, holi-workflow, workflow-builder';
    }

    static get library() {
        return 'holi';
    }

    static get componentName() {
        return 'workflow';
    }

    static templateId = 'workflow-template';

    constructor(container, options = {}) {
        super(container, options);
        this.templateId = WorkflowComponent.templateId;
        this.stepsEndpoint = this.container.getAttribute('data-steps-endpoint') || this.container.getAttribute('steps-endpoint') || '';
        this.source = this.container.getAttribute('data-source') || '';
        this.workflowId = this.container.getAttribute('data-workflow-id') || 'workflow';
        this.workflowTitle = this.container.getAttribute('data-title') || 'Workflow';
        this.readonly = this.readBooleanAttr(['readonly', 'data-readonly'], false);
        this.allowCycles = this.readBooleanAttr(['allow-cycles', 'data-allow-cycles'], false);
        this.requireSingleStart = this.readBooleanAttr(['require-single-start', 'data-require-single-start'], true);
        this.requireProcessSteps = this.readBooleanAttr(['require-process-steps', 'data-require-process-steps'], true);
        this.hideJson = this.readBooleanAttr(['hide-json', 'data-hide-json'], false);
        this.zoom = this.clampZoom(Number(this.readAttr(['zoom'], '1')) || 1);
        // What the host says about nodes (live status, a summary line) is not part of the graph: it is never exported.
        this.nodeStates = new Map();
        // Problems a host found that the component cannot know of (what a server refused); cleared by the next change.
        this.externalIssues = [];
        this.pendingMessage = '';
        this.pendingFocus = '';
        this.panState = null;
        this.fieldCounter = 0;
        this.steps = [];
        this.validation = { valid: true, issues: [] };
        this.draggedType = '';
        this.selectedNodeId = '';
        this.selectedConnectionId = '';
        this.linking = null;
        this.dragState = null;
        this.editingNodeId = '';
        // Engine-neutral toolbox: which draggable node types exist. Configurable via
        // `node-types` / `data-node-types` (JSON [{type,label}]); defaults are generic.
        this.nodeTypes = this.readJsonAttr(['node-types', 'data-node-types'], null) || [
            { type: 'action', label: 'Action Step' },
            { type: 'decision', label: 'Decision Gate', branches: ['true', 'false'] }
        ];
        this.history = [];
        this.historyIndex = -1;
        this.maxHistory = 50;
        this.isApplyingHistory = false;
        this.hovering = false;
        this.graph = this.createEmptyGraph();
        this.boundClick = (event) => this.handleClick(event);
        this.boundSubmit = (event) => this.handleDialogSubmit(event);
        this.boundPointerDown = (event) => this.handlePointerDown(event);
        this.boundPointerMove = (event) => this.handlePointerMove(event);
        this.boundPointerUp = (event) => this.handlePointerUp(event);
        this.boundKeyDown = (event) => this.handleKeyDown(event);
        this.boundDragStart = (event) => this.handleDragStart(event);
        this.boundDragOver = (event) => event.preventDefault();
        this.boundDrop = (event) => this.handleDrop(event);
        this.boundStepChange = () => this.applySelectedStepToDialog();
        this.boundStepSearch = () => this.handleStepSearch();
        this.boundPointerEnter = () => { this.hovering = true; };
        this.boundPointerLeave = () => { this.hovering = false; };
        this.boundConnectionCondition = () => this.applyConnectionCondition();
        this.boundNodeKeyDown = (event) => this.handleNodeKeyDown(event);
        this.boundWheel = (event) => this.handleWheel(event);
        this.boundDialogKeyDown = (event) => this.handleDialogKeyDown(event);
        this.init();
    }

    async init() {
        this.validateStructure();
        // slotted title, summary and actions: taken before the template is drawn, as every other component does (they were left above it, and the template's own shown)
        this.slots = this.captureSlots();
        await this.loadSteps();
        await this.loadInitialGraph();
        await this.render();
    }

    createEmptyGraph() {
        return {
            schemaVersion: 'holi-workflow/v1',
            id: this.workflowId,
            title: this.workflowTitle,
            nodes: [],
            connections: []
        };
    }

    async loadSteps() {
        const inline = this.container.getAttribute('data-steps') || '';
        if (inline.trim()) {
            this.steps = this.normalizeSteps(this.parseJson(inline));
            return;
        }
        if (!this.stepsEndpoint) {
            this.steps = [];
            return;
        }
        try {
            const response = await fetch(this.stepsEndpoint, { credentials: 'same-origin' });
            if (!response.ok) {
                this.steps = [];
                return;
            }
            this.steps = this.normalizeSteps(await response.json());
        } catch (_error) {
            this.steps = [];
        }
    }

    async loadInitialGraph() {
        const inline = this.container.getAttribute('data-definition') || '';
        let payload = null;
        if (inline.trim()) {
            payload = this.parseJson(inline);
        } else if (this.source.trim()) {
            try {
                const response = await fetch(this.source, { credentials: 'same-origin' });
                if (response.ok) payload = await response.json();
            } catch (_error) {}
        }
        this.graph = this.normalizeGraph(payload || this.graph);
    }

    normalizeSteps(payload) {
        const rawSteps = Array.isArray(payload) ? payload : (Array.isArray(payload?.steps) ? payload.steps : []);
        return rawSteps.map((step, index) => {
            const id = String(step?.id || step?.value || `step_${index + 1}`);
            const label = String(step?.label || step?.name || id);
            const serializedState = step?.serializedState ?? step?.state ?? step?.payload ?? step?.expression ?? '';
            return {
                id,
                label,
                description: String(step?.description || ''),
                serializedState: this.stringifyState(serializedState)
            };
        });
    }

    normalizeGraph(payload = {}) {
        const nodes = Array.isArray(payload.nodes) ? payload.nodes : [];
        const connections = Array.isArray(payload.connections) ? payload.connections : [];
        return {
            schemaVersion: payload.schemaVersion || 'holi-workflow/v1',
            id: String(payload.id || this.workflowId),
            title: String(payload.title || this.workflowTitle),
            nodes: nodes.map((node, index) => this.normalizeNode(node, index)),
            connections: connections.map((connection, index) => ({
                id: String(connection.id || `connection_${index + 1}`),
                from: String(connection.from || ''),
                to: String(connection.to || ''),
                branch: String(connection.branch || 'default'),
                condition: String(connection.condition || '')
            })).filter((connection) => connection.from && connection.to)
        };
    }

    normalizeNode(node = {}, index = 0) {
        const type = this.resolveNodeType(node.type);
        const id = String(node.id || `node_${Date.now()}_${index + 1}`);
        return {
            id,
            type,
            title: String(node.title || this.getNodeTypeLabel(type) || 'Step'),
            processStepId: String(node.processStepId || ''),
            processStepLabel: String(node.processStepLabel || ''),
            serializedState: this.stringifyState(node.serializedState ?? node.processStepState ?? ''),
            config: this.normalizeConfig(node.config),
            x: Number.isFinite(Number(node.x)) ? Number(node.x) : 80 + index * 260,
            y: Number.isFinite(Number(node.y)) ? Number(node.y) : 80
        };
    }

    /** A node's configuration: the values of its type's fields, by name, as text. */
    normalizeConfig(value) {
        let source = value;
        if (typeof source === 'string') source = this.parseJson(source);
        const config = {};
        if (!source || typeof source !== 'object' || Array.isArray(source)) return config;
        Object.keys(source).forEach((key) => {
            const v = source[key];
            if (v == null) return;
            config[key] = typeof v === 'string' ? v : String(v);
        });
        return config;
    }

    clampZoom(value) {
        const z = Number(value);
        if (!Number.isFinite(z)) return 1;
        return Math.min(2, Math.max(0.5, Math.round(z * 4) / 4));
    }

    getTypeDef(type) {
        return (this.nodeTypes || []).find((nt) => nt.type === type) || null;
    }

    /** Resolve a requested node type against the configured set; falls back to the first type. */
    resolveNodeType(type) {
        const requested = String(type || '').trim().toLowerCase();
        const match = (this.nodeTypes || []).find((nt) => String(nt.type).toLowerCase() === requested);
        if (match) return match.type;
        return (this.nodeTypes && this.nodeTypes[0] && this.nodeTypes[0].type) || 'action';
    }

    stringifyState(value) {
        if (value == null) return '';
        if (typeof value === 'string') return value;
        try {
            return JSON.stringify(value);
        } catch (_error) {
            return String(value);
        }
    }

    parseJson(raw) {
        try {
            return JSON.parse(String(raw || ''));
        } catch (_error) {
            return null;
        }
    }

    async render() {
        await super.render();
        this.element = this.container.querySelector('.holi-workflow');
        this.stageEl = this.container.querySelector('[data-role="stage"]');
        this.linesEl = this.container.querySelector('[data-role="lines"]');
        this.nodesEl = this.container.querySelector('[data-role="nodes"]');
        this.jsonEl = this.container.querySelector('[data-role="json"]');
        this.statusEl = this.container.querySelector('[data-role="status"]');
        this.issuesEl = this.container.querySelector('[data-role="issues"]');
        this.modalEl = this.container.querySelector('[data-role="modal"]');
        this.dialogEl = this.container.querySelector('[data-role="dialog"]');
        this.stepSelectEl = this.container.querySelector('[data-field="processStep"]');
        this.stepSearchEl = this.container.querySelector('[data-field="processStepSearch"]');
        this.serializedStateEl = this.container.querySelector('[data-field="serializedState"]');
        this.nodeTypesEl = this.container.querySelector('[data-role="node-types"]');
        this.viewportEl = this.container.querySelector('[data-role="viewport"]');
        this.fieldsEl = this.container.querySelector('[data-role="fields"]');
        this.linksEl = this.container.querySelector('[data-role="links"]');
        this.connectionListEl = this.container.querySelector('[data-role="connection-list"]');
        this.connectionsBoxEl = this.container.querySelector('[data-role="connections-box"]');
        this.zoomLevelEl = this.container.querySelector('[data-role="zoom-level"]');
        this.keysEl = this.container.querySelector('[data-role="keys"]');
        this.connectionInspectorEl = this.container.querySelector('[data-role="connection-inspector"]');
        this.connectionSummaryEl = this.container.querySelector('[data-role="connection-summary"]');
        this.connectionConditionEl = this.container.querySelector('[data-field="connection-condition"]');
        this.undoBtn = this.element.querySelector('[data-action="undo"]');
        this.redoBtn = this.element.querySelector('[data-action="redo"]');

        this.projectSlot('title');
        this.projectSlot('summary');
        this.projectSlot('actions');

        this.element.addEventListener('click', this.boundClick);
        this.element.addEventListener('pointerdown', this.boundPointerDown);
        this.element.addEventListener('dragstart', this.boundDragStart);
        this.element.addEventListener('pointerenter', this.boundPointerEnter);
        this.element.addEventListener('pointerleave', this.boundPointerLeave);
        document.addEventListener('pointermove', this.boundPointerMove);
        document.addEventListener('pointerup', this.boundPointerUp);
        document.addEventListener('keydown', this.boundKeyDown);
        this.nodesEl.addEventListener('keydown', this.boundNodeKeyDown);
        this.stageEl.addEventListener('wheel', this.boundWheel, { passive: false });
        this.dialogEl.addEventListener('keydown', this.boundDialogKeyDown);
        this.stageEl.addEventListener('dragover', this.boundDragOver);
        this.stageEl.addEventListener('drop', this.boundDrop);
        this.dialogEl.addEventListener('submit', this.boundSubmit);
        this.stepSelectEl.addEventListener('change', this.boundStepChange);
        this.stepSearchEl?.addEventListener('input', this.boundStepSearch);
        this.connectionConditionEl?.addEventListener('input', this.boundConnectionCondition);
        this.element.dataset.readonly = this.readonly ? 'true' : 'false';

        if (this.hideJson) {
            this.container.querySelector('.workflow-output')?.setAttribute('hidden', '');
            this.element.querySelectorAll('[data-action="export-json"], [data-action="import-json"]').forEach((b) => b.setAttribute('hidden', ''));
        }
        if (this.keysEl) this.keysEl.hidden = this.readonly;
        this.applyZoom();
        this.renderNodeTypes();
        this.renderAll();
        this.pushHistory(); // baseline snapshot for undo
        // The host cannot know when the graph is drawn: it waits for this (it bubbles, so the <workflow> element gets it).
        this.element.dispatchEvent(new CustomEvent('workflowready', { detail: { workflow: this.exportGraph() }, bubbles: true }));
    }

    renderAll() {
        this.renderNodes();
        this.renderConnections();
        this.renderJson();
        this.renderIssues();
        this.renderStatus();
    }

    /** The node that has the keyboard focus, so a redraw can give it back. */
    focusedNodeId() {
        const active = document.activeElement;
        if (active && active.matches && active.matches('[data-role="node"]') && this.nodesEl?.contains(active)) return active.dataset.nodeId;
        return '';
    }

    /** Words for a person who cannot see the node: what it is, what it holds, how it is doing, what is wrong with it. */
    describeNode(node, state, problems) {
        const parts = [`${node.title}, ${this.getNodeTypeLabel(node.type)}`, this.nodeSummary(node)];
        if (state && (state.text || state.status)) parts.push(state.text || state.status);
        const outgoing = this.graph.connections.filter((c) => c.from === node.id)
            .map((c) => this.getNode(c.to)).filter(Boolean).map((n) => n.title);
        if (outgoing.length) parts.push(`flows to ${outgoing.join(', ')}`);
        problems.forEach((p) => parts.push(`problem: ${p.message}`));
        return parts.filter(Boolean).join('. ');
    }

    /** The line under a node's title: the host's summary, else the values of its type's fields, else its process step. */
    nodeSummary(node) {
        const state = this.nodeStates.get(node.id);
        if (state && state.summary) return state.summary;
        const fields = this.getTypeDef(node.type)?.fields;
        if (Array.isArray(fields) && fields.length) {
            const marked = fields.filter((field) => field.summary === true);
            const shown = (marked.length ? marked : fields).map((field) => node.config?.[field.name]).filter(Boolean)
                .map((v) => (v.length > 48 ? `${v.slice(0, 45)}...` : v));
            return shown.length ? shown.join(' | ') : 'Not set yet';
        }
        return node.processStepLabel || 'No process step selected';
    }

    renderNodes() {
        const focusId = this.pendingFocus || this.focusedNodeId();
        this.pendingFocus = '';
        const fragment = document.createDocumentFragment();
        this.graph.nodes.forEach((node) => {
            const nodeFragment = this.cloneTemplate('workflow-node-template');
            const el = nodeFragment.querySelector('[data-role="node"]');
            el.dataset.nodeId = node.id;
            el.dataset.nodeType = node.type;
            el.style.left = `${node.x}px`;
            el.style.top = `${node.y}px`;
            el.classList.toggle('is-selected', node.id === this.selectedNodeId);
            el.classList.toggle('is-dragging', node.id === this.dragState?.nodeId);
            el.classList.toggle('is-linking', this.linking?.from === node.id);
            el.querySelector('[data-role="title"]').textContent = node.title;
            el.querySelector('[data-role="type"]').textContent = this.getNodeTypeLabel(node.type);
            el.querySelector('[data-role="step"]').textContent = this.nodeSummary(node);
            const state = this.nodeStates.get(node.id);
            const statusEl = el.querySelector('[data-role="node-status"]');
            if (state && (state.text || state.status) && statusEl) {
                statusEl.hidden = false;
                statusEl.textContent = state.text || state.status;
                statusEl.dataset.status = state.status || '';
                el.dataset.status = state.status || '';
            }
            const problems = this.issuesOf(node.id);
            if (problems.length) {
                el.dataset.invalid = 'true';
                el.setAttribute('aria-invalid', 'true');
            }
            el.setAttribute('aria-label', this.describeNode(node, state, problems));
            this.renderOutputPorts(el, node);
            fragment.appendChild(nodeFragment);
        });
        this.nodesEl.replaceChildren(fragment);
        if (focusId) this.nodesEl.querySelector(`[data-node-id="${CSS.escape(focusId)}"]`)?.focus();
    }

    /** Outgoing branch labels for a node's type (configurable); a single 'default' when none declared. */
    getNodeBranches(node) {
        const def = (this.nodeTypes || []).find((nt) => nt.type === node?.type);
        if (def?.terminal) return [];
        const branches = Array.isArray(def?.branches)
            ? def.branches.map((branch) => String(branch || '').trim()).filter(Boolean)
            : [];
        return branches.length ? branches : ['default'];
    }

    getNodeTypeLabel(type) {
        const def = (this.nodeTypes || []).find((nt) => nt.type === type);
        return def?.label || String(type || '');
    }

    /** Vertical position (0..1) of a branch's output port on a node's right edge. */
    getBranchPortFraction(node, branch) {
        const branches = this.getNodeBranches(node);
        let index = branches.indexOf(String(branch || 'default'));
        if (index < 0) index = 0;
        return (index + 1) / (branches.length + 1);
    }

    /** Render one draggable output port per branch on the right edge of a node. */
    renderOutputPorts(nodeEl, node) {
        const branches = this.getNodeBranches(node);
        const labelled = branches.length > 1 || (branches[0] && branches[0] !== 'default');
        branches.forEach((branch, index) => {
            const portFragment = this.cloneTemplate('workflow-port-template');
            const port = portFragment.querySelector('[data-role="port-out"]');
            port.dataset.branch = branch;
            port.style.top = `${((index + 1) / (branches.length + 1)) * 100}%`;
            port.title = labelled ? `Drag to connect (${branch})` : 'Drag to a target node to connect';
            const label = port.querySelector('[data-role="port-label"]');
            if (label) label.textContent = labelled ? branch : '';
            nodeEl.appendChild(portFragment);
        });
    }

    renderConnections() {
        this.linesEl.replaceChildren();
        this.graph.connections.forEach((connection) => {
            const from = this.getNode(connection.from);
            const to = this.getNode(connection.to);
            if (!from || !to) return;
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            const startX = from.x + NODE_SIZE.width;
            const startY = from.y + NODE_SIZE.height * this.getBranchPortFraction(from, connection.branch);
            const endX = to.x;
            const endY = to.y + NODE_SIZE.height / 2;
            const mid = Math.max(48, Math.abs(endX - startX) / 2);
            path.setAttribute('d', `M ${startX} ${startY} C ${startX + mid} ${startY}, ${endX - mid} ${endY}, ${endX} ${endY}`);
            path.dataset.connectionId = connection.id;
            path.dataset.branch = connection.branch;
            path.classList.toggle('is-selected', connection.id === this.selectedConnectionId);
            path.classList.toggle('has-condition', Boolean(connection.condition));
            path.setAttribute('tabindex', this.readonly ? '-1' : '0');
            const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
            title.textContent = connection.condition
                ? `${connection.branch}: ${connection.condition}`
                : connection.branch;
            path.appendChild(title);
            this.linesEl.appendChild(path);
        });

        // Rubber-band line while dragging from an output port.
        if (this.linking?.mode === 'drag' && this.linking.pointer) {
            const from = this.getNode(this.linking.from);
            if (from) {
                const startX = from.x + NODE_SIZE.width;
                const startY = from.y + NODE_SIZE.height * this.getBranchPortFraction(from, this.linking.branch);
                const { x: endX, y: endY } = this.linking.pointer;
                const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                const mid = Math.max(48, Math.abs(endX - startX) / 2);
                path.setAttribute('d', `M ${startX} ${startY} C ${startX + mid} ${startY}, ${endX - mid} ${endY}, ${endX} ${endY}`);
                path.classList.add('is-linking');
                this.linesEl.appendChild(path);
            }
        }

        this.renderConnectionInspector();
        this.renderConnectionList();
    }

    /** The connections as a list of buttons: the way to find, select and remove one without a pointer. */
    renderConnectionList() {
        if (!this.connectionListEl) return;
        const fragment = document.createDocumentFragment();
        this.graph.connections.forEach((connection) => {
            const from = this.getNode(connection.from);
            const to = this.getNode(connection.to);
            if (!from || !to) return;
            const item = this.cloneTemplate('workflow-connection-item-template');
            const li = item.querySelector('li');
            li.dataset.connectionId = connection.id;
            const labelled = this.getNodeBranches(from).length > 1;
            const text = `${from.title} to ${to.title}${labelled ? ` (${connection.branch})` : ''}`;
            const select = item.querySelector('[data-role="connection-select"]');
            select.textContent = text;
            select.dataset.connectionId = connection.id;
            select.setAttribute('aria-pressed', connection.id === this.selectedConnectionId ? 'true' : 'false');
            const remove = item.querySelector('[data-role="connection-remove"]');
            remove.dataset.connectionId = connection.id;
            remove.setAttribute('aria-label', `Remove the connection ${text}`);
            remove.hidden = this.readonly;
            fragment.appendChild(item);
        });
        this.connectionListEl.replaceChildren(fragment);
        if (this.connectionsBoxEl) this.connectionsBoxEl.hidden = this.graph.connections.length === 0;
    }

    /** Show the condition editor for the selected connection; hide it when nothing is selected. */
    renderConnectionInspector() {
        if (!this.connectionInspectorEl) return;
        const connection = this.selectedConnectionId ? this.getConnection(this.selectedConnectionId) : null;
        if (!connection || this.readonly) {
            this.connectionInspectorEl.hidden = true;
            return;
        }
        this.connectionInspectorEl.hidden = false;
        if (this.connectionSummaryEl) {
            this.connectionSummaryEl.textContent = `${connection.from} -> ${connection.to} (${connection.branch})`;
        }
        // Don't clobber the caret while the author is typing in this same field.
        if (this.connectionConditionEl && document.activeElement !== this.connectionConditionEl) {
            this.connectionConditionEl.value = connection.condition || '';
        }
    }

    /** Persist the inspector's condition input onto the selected connection. */
    applyConnectionCondition() {
        if (this.readonly) return;
        const connection = this.getConnection(this.selectedConnectionId);
        if (!connection) return;
        connection.condition = this.connectionConditionEl.value;
        this.renderConnections();
        this.notifyChange();
    }

    renderJson() {
        if (this.jsonEl) this.jsonEl.value = JSON.stringify(this.exportGraph(), null, 2);
    }

    /** What a person hears next: kept until the next redraw says it (the status region is a live region). */
    announce(message) {
        this.pendingMessage = String(message || '');
        if (this.statusEl) this.renderStatus(this.pendingMessage);
    }

    renderStatus(message = '') {
        if (!this.statusEl) return;
        if (!message && this.pendingMessage) {
            message = this.pendingMessage;
            this.pendingMessage = '';
        }
        if (message) {
            this.statusEl.textContent = message;
            return;
        }
        if (this.linking) {
            this.statusEl.textContent = `Choose a target node for the ${this.linking.branch} branch: Enter on it connects, Escape cancels.`;
            return;
        }
        if (this.selectedConnectionId) {
            const connection = this.getConnection(this.selectedConnectionId);
            this.statusEl.textContent = connection
                ? `Selected connection: ${connection.from} -> ${connection.to} (${connection.branch})`
                : '';
            return;
        }
        this.statusEl.textContent = `${this.graph.nodes.length} nodes, ${this.graph.connections.length} connections`;
    }

    /** What is wrong, by the component's own checks and by what the host found. */
    allIssues() {
        return [...(this.validation.issues || []), ...this.externalIssues];
    }

    issuesOf(nodeId) {
        return this.allIssues().filter((issue) => issue.nodeId && issue.nodeId === nodeId);
    }

    renderIssues() {
        if (!this.issuesEl) return;
        this.issuesEl.replaceChildren();
        this.allIssues().slice(0, 12).forEach((issue) => {
            const fragment = this.cloneTemplate('workflow-issue-template');
            const item = fragment.querySelector('li');
            const button = fragment.querySelector('[data-role="issue-focus"]');
            if (issue.nodeId && this.getNode(issue.nodeId)) {
                button.textContent = issue.message;
                button.dataset.nodeId = issue.nodeId;
            } else {
                item.replaceChildren(document.createTextNode(issue.message));
            }
            this.issuesEl.appendChild(item);
        });
    }

    /**
     * Problems the host found (what a server would refuse): [{ message, nodeId? }]. They are listed with the component's own, a node they name
     * says so to a screen reader, and the next change to the graph clears them (they were about the graph as it was).
     */
    setIssues(issues) {
        this.externalIssues = (Array.isArray(issues) ? issues : []).map((issue) => ({
            code: String(issue?.code || 'host'),
            message: String(issue?.message || issue || ''),
            nodeId: issue?.nodeId ? String(issue.nodeId) : ''
        })).filter((issue) => issue.message);
        this.renderNodes();
        this.renderIssues();
        const total = this.allIssues().length;
        this.announce(total ? `${total} problem${total === 1 ? '' : 's'} found.` : 'No problems found.');
    }

    clearIssues() {
        if (!this.externalIssues.length) return;
        this.externalIssues = [];
        this.renderNodes();
        this.renderIssues();
    }

    /** What the host says of nodes, by id: { status: 'ok'|'warn'|'error'|'idle'|..., text, summary }. Not part of the graph. */
    setNodeStates(states) {
        this.nodeStates = new Map(Object.entries(states || {}).map(([id, state]) => [id, {
            status: String(state?.status || ''), text: String(state?.text || ''), summary: String(state?.summary || '')
        }]));
        this.renderNodes();
    }

    /** Replaces the graph (no change event, no undo step): how a host shows a graph it holds. */
    setGraph(payload) {
        this.graph = this.normalizeGraph(payload || this.createEmptyGraph());
        this.linking = null;
        this.selectedNodeId = '';
        this.selectedConnectionId = '';
        this.externalIssues = [];
        this.nodeStates = new Map();
        this.validation = { valid: true, issues: [] };
        this.history = [];
        this.historyIndex = -1;
        this.renderAll();
        this.pushHistory();
    }

    /** Looking only, or editing: the same canvas. */
    setReadOnly(flag) {
        this.readonly = !!flag;
        if (this.element) this.element.dataset.readonly = this.readonly ? 'true' : 'false';
        if (this.keysEl) this.keysEl.hidden = this.readonly;
        this.linking = null;
        this.renderAll();
        this.updateUndoRedoState();
    }

    renderNodeTypes() {
        if (!this.nodeTypesEl) return;
        this.nodeTypesEl.replaceChildren();
        (this.nodeTypes || []).forEach((nodeType) => {
            const type = String(nodeType?.type || '').trim();
            if (!type) return;
            const fragment = this.cloneTemplate('workflow-node-type-template');
            const button = fragment.querySelector('[data-role="node-type"]');
            button.dataset.nodeType = type;
            button.textContent = nodeType.label || type;
            this.nodeTypesEl.appendChild(fragment);
        });
    }

    handleClick(event) {
        const actionEl = event.target.closest('[data-action]');
        const nodeEl = event.target.closest('[data-role="node"]');
        const connectionEl = event.target.closest('[data-connection-id]');
        // Resolve everything to plain strings up-front: any handler below may re-render and detach
        // these elements, so we must not read from them afterwards.
        const action = actionEl && this.element.contains(actionEl) ? actionEl.getAttribute('data-action') : '';
        const nodeId = nodeEl ? nodeEl.dataset.nodeId : '';

        if (connectionEl && this.linesEl.contains(connectionEl)) {
            this.selectConnection(connectionEl.dataset.connectionId);
            return;
        }

        const issueEl = event.target.closest('[data-role="issue-focus"]');
        if (issueEl && issueEl.dataset.nodeId) {
            this.focusNode(issueEl.dataset.nodeId);
            return;
        }
        const listedEl = event.target.closest('[data-role="connection-select"]');
        if (listedEl) {
            this.selectConnection(listedEl.dataset.connectionId);
            return;
        }
        if (action === 'remove-listed-connection') {
            if (this.readonly) return;
            const id = actionEl.dataset.connectionId;
            const gone = this.getConnection(id);
            this.graph.connections = this.graph.connections.filter((connection) => connection.id !== id);
            if (this.selectedConnectionId === id) this.selectedConnectionId = '';
            this.announce(gone ? `Removed the connection from ${this.getNode(gone.from)?.title} to ${this.getNode(gone.to)?.title}.` : 'Removed.');
            this.renderAll();
            this.notifyChange();
            return;
        }
        if (action === 'zoom-in') { this.setZoom(this.zoom + 0.25); return; }
        if (action === 'zoom-out') { this.setZoom(this.zoom - 0.25); return; }
        if (action === 'zoom-reset') { this.setZoom(1); return; }

        // Click a toolbox node type to add a node of that type (also draggable onto the canvas).
        const typeEl = event.target.closest('[data-role="node-type"]');
        if (typeEl && !this.readonly) {
            this.addNode(typeEl.dataset.nodeType);
            return;
        }

        // A command button (toolbar or on a node) — run the action. Handled before any node
        // selection re-render, so the button element isn't detached out from under us.
        if (action) {
            if (action === 'validate') this.validateAndReport();
            if (action === 'save') this.saveWorkflow();
            if (this.readonly && !['validate', 'export-json', 'close-dialog', 'save'].includes(action)) return;
            if (action === 'undo') this.undo();
            if (action === 'redo') this.redo();
            if (action === 'auto-layout') this.autoLayout();
            if (action === 'remove-connection') this.removeSelectedConnection();
            if (action === 'export-json') this.exportWorkflow();
            if (action === 'import-json') this.importWorkflow();
            if (action === 'clear') this.clearWorkflow();
            if (action === 'edit-node' && nodeId) this.openDialog(nodeId);
            if (action === 'close-dialog') this.closeDialog();
            if (action === 'delete-node') this.deleteEditingNode();
            if (action === 'disconnect-node') this.disconnectEditingNode();
            return;
        }

        // Plain click on a node body — select it.
        if (nodeId) this.selectNode(nodeId);
    }

    handlePointerDown(event) {
        const nodeEl = event.target.closest('[data-role="node"]');
        if (!nodeEl || !this.nodesEl.contains(nodeEl)) {
            this.startPan(event);
            return;
        }
        if (this.readonly) return;

        // Drag from a branch output port to draw a connection to a target node.
        const portEl = event.target.closest('[data-role="port-out"]');
        if (portEl) {
            const source = this.getNode(nodeEl.dataset.nodeId);
            if (!source) return;
            const branch = portEl.dataset.branch || 'default';
            this.linking = { from: source.id, branch, mode: 'drag', pointer: null };
            this.selectedNodeId = source.id;
            this.selectedConnectionId = '';
            event.preventDefault();
            this.renderNodes();
            this.renderStatus();
            return;
        }

        if (event.target.closest('button, input, select, textarea, label')) return;
        const node = this.getNode(nodeEl.dataset.nodeId);
        if (!node) return;
        this.dragState = {
            nodeId: node.id,
            startClientX: event.clientX,
            startClientY: event.clientY,
            startX: node.x,
            startY: node.y,
            moved: false
        };
        this.selectedNodeId = node.id;
        this.selectedConnectionId = '';
        nodeEl.setPointerCapture?.(event.pointerId);
        nodeEl.classList.add('is-dragging');
    }

    /** A point of the stage under the pointer, in the stage's own (unzoomed) units. */
    stagePoint(event) {
        const rect = this.stageEl.getBoundingClientRect();
        return {
            x: (event.clientX - rect.left + this.stageEl.scrollLeft) / this.zoom,
            y: (event.clientY - rect.top + this.stageEl.scrollTop) / this.zoom
        };
    }

    /** Dragging empty canvas scrolls it (the stage's scrollbars do the rest). */
    startPan(event) {
        if (event.button !== undefined && event.button !== 0) return;
        if (!this.stageEl.contains(event.target)) return;
        if (event.target.closest('path, button, input, select, textarea, label, [data-role="node"]')) return;
        this.panState = { x: event.clientX, y: event.clientY, left: this.stageEl.scrollLeft, top: this.stageEl.scrollTop };
        this.stageEl.classList.add('is-panning');
    }

    handlePointerMove(event) {
        if (this.panState) {
            this.stageEl.scrollLeft = this.panState.left - (event.clientX - this.panState.x);
            this.stageEl.scrollTop = this.panState.top - (event.clientY - this.panState.y);
            return;
        }
        if (this.linking?.mode === 'drag') {
            this.linking.pointer = this.stagePoint(event);
            this.renderConnections();
            return;
        }
        if (!this.dragState) return;
        const node = this.getNode(this.dragState.nodeId);
        if (!node) return;
        const dx = (event.clientX - this.dragState.startClientX) / this.zoom;
        const dy = (event.clientY - this.dragState.startClientY) / this.zoom;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) this.dragState.moved = true;
        node.x = Math.max(20, this.dragState.startX + dx);
        node.y = Math.max(20, this.dragState.startY + dy);
        const nodeEl = this.nodesEl.querySelector(`[data-node-id="${node.id}"]`);
        if (nodeEl) {
            nodeEl.style.left = `${node.x}px`;
            nodeEl.style.top = `${node.y}px`;
        }
        this.renderConnections();
        this.renderJson();
    }

    handlePointerUp(event) {
        if (this.panState) {
            this.panState = null;
            this.stageEl.classList.remove('is-panning');
            return;
        }
        // Finish a port drag: connect to whatever node is under the pointer.
        if (this.linking?.mode === 'drag') {
            const under = event ? document.elementFromPoint(event.clientX, event.clientY) : null;
            const targetEl = under?.closest?.('[data-role="node"]');
            const targetId = targetEl && this.nodesEl.contains(targetEl) ? targetEl.dataset.nodeId : '';
            if (targetId && targetId !== this.linking.from) {
                this.completeConnection(targetId);
            } else {
                this.linking = null;
                this.renderAll();
            }
            return;
        }
        if (!this.dragState) return;
        const moved = this.dragState.moved;
        this.dragState = null;
        this.renderNodes();
        this.renderConnections();
        this.renderStatus();
        if (moved) this.notifyChange();
    }

    handleKeyDown(event) {
        if (event.key === 'Escape') {
            if (this.modalEl && !this.modalEl.hidden) {
                this.closeDialog();
                return;
            }
            if (this.linking) {
                this.linking = null;
                this.announce('Connection cancelled.');
                this.renderAll();
            }
            return;
        }

        if (event.key === 'Delete' || event.key === 'Backspace') {
            // Only when pointing at this builder or a node has the focus, not readonly, dialog closed, and not typing in a field.
            const focused = this.focusedNodeId();
            if (this.readonly || !(this.hovering || focused)) return;
            if (this.modalEl && !this.modalEl.hidden) return;
            const tag = String(document.activeElement?.tagName || '').toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
            if (this.selectedConnectionId) {
                event.preventDefault();
                this.removeSelectedConnection();
            } else if (focused || this.selectedNodeId) {
                event.preventDefault();
                this.deleteNode(focused || this.selectedNodeId);
            }
        }
    }

    // -------------------------------------------------------------------------
    // Keyboard: every thing the pointer does
    // -------------------------------------------------------------------------

    handleNodeKeyDown(event) {
        const nodeEl = event.target.closest('[data-role="node"]');
        if (!nodeEl || event.target !== nodeEl) return;
        if (event.ctrlKey || event.metaKey) return;
        const id = nodeEl.dataset.nodeId;
        const key = event.key;
        if (key === 'Enter' || key === ' ') {
            event.preventDefault();
            if (this.linking && this.linking.from !== id) {
                this.completeConnection(id);
                return;
            }
            if (key === 'Enter' && !this.readonly) this.openDialog(id);
            else this.focusNode(id);
            return;
        }
        const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        if (arrows[key]) {
            event.preventDefault();
            const [dx, dy] = arrows[key];
            if (event.altKey && !this.readonly) this.moveNode(id, dx * 16, dy * 16);
            else this.focusNeighbour(id, dx, dy);
            return;
        }
        if ((key === 'c' || key === 'C') && !this.readonly) {
            event.preventDefault();
            this.startKeyLink(id);
            return;
        }
        if (key === '+' || key === '=') { event.preventDefault(); this.setZoom(this.zoom + 0.25); return; }
        if (key === '-') { event.preventDefault(); this.setZoom(this.zoom - 0.25); return; }
        if (key === '0') { event.preventDefault(); this.setZoom(1); }
    }

    /** Puts the keyboard focus on a node (and selects it). */
    focusNode(id) {
        if (!this.getNode(id)) return;
        this.selectedNodeId = id;
        this.selectedConnectionId = '';
        this.pendingFocus = id;
        this.renderNodes();
        this.renderConnections();
        this.renderStatus();
    }

    /** The nearest node in the direction of an arrow key. */
    focusNeighbour(id, dx, dy) {
        const from = this.getNode(id);
        if (!from) return;
        let best = null;
        let bestScore = Infinity;
        this.graph.nodes.forEach((node) => {
            if (node.id === id) return;
            const ox = node.x - from.x;
            const oy = node.y - from.y;
            const along = ox * dx + oy * dy;
            if (along <= 0) return;
            const across = Math.abs(dx ? oy : ox);
            const score = along + across * 2;
            if (score < bestScore) {
                bestScore = score;
                best = node;
            }
        });
        if (best) this.focusNode(best.id);
    }

    moveNode(id, dx, dy) {
        const node = this.getNode(id);
        if (!node) return;
        node.x = Math.max(20, node.x + dx);
        node.y = Math.max(20, node.y + dy);
        this.announce(`${node.title} moved.`);
        this.pendingFocus = id;
        this.renderAll();
        this.notifyChange();
    }

    /** C on a node: start a connection from its first branch; C again picks the next branch. */
    startKeyLink(id) {
        const node = this.getNode(id);
        if (!node) return;
        const branches = this.getNodeBranches(node);
        if (!branches.length) {
            this.announce(`${node.title} has nothing to connect to: it ends the flow.`);
            return;
        }
        let index = 0;
        if (this.linking && this.linking.mode === 'key' && this.linking.from === id) {
            index = (branches.indexOf(this.linking.branch) + 1) % branches.length;
        }
        this.linking = { from: id, branch: branches[index], mode: 'key', pointer: null };
        const branchText = branches.length > 1 ? `, branch ${branches[index]}` : '';
        this.announce(`Connecting from ${node.title}${branchText}. Move to the target node and press Enter; Escape cancels${branches.length > 1 ? '; C picks the next branch' : ''}.`);
        this.pendingFocus = id;
        this.renderAll();
    }

    handleWheel(event) {
        if (!event.ctrlKey) return;
        event.preventDefault();
        this.setZoom(this.zoom + (event.deltaY < 0 ? 0.25 : -0.25));
    }

    setZoom(value) {
        const next = this.clampZoom(value);
        if (next === this.zoom) return;
        this.zoom = next;
        this.applyZoom();
        this.announce(`Zoom ${Math.round(next * 100)} percent.`);
    }

    applyZoom() {
        this.viewportEl?.style.setProperty('--workflow-zoom', String(this.zoom));
        if (this.zoomLevelEl) this.zoomLevelEl.textContent = `${Math.round(this.zoom * 100)}%`;
    }

    /** Tab stays inside the open dialog. */
    handleDialogKeyDown(event) {
        if (event.key !== 'Tab') return;
        const controls = Array.from(this.dialogEl.querySelectorAll('input, select, textarea, button'))
            .filter((el) => !el.disabled && !el.closest('[hidden]'));
        if (!controls.length) return;
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    handleDragStart(event) {
        const source = event.target.closest('[data-node-type]');
        if (!source) return;
        this.draggedType = source.dataset.nodeType;
        event.dataTransfer?.setData?.('text/plain', this.draggedType);
    }

    handleDrop(event) {
        event.preventDefault();
        if (this.readonly) return;
        const type = event.dataTransfer?.getData?.('text/plain') || this.draggedType || 'action';
        const point = this.stagePoint(event);
        this.addNode(type, point.x - NODE_SIZE.width / 2, point.y - NODE_SIZE.height / 2);
    }

    addNode(type, x, y) {
        if (this.readonly) return;
        const count = this.graph.nodes.length;
        // Not given a place (a click or a key, not a drop): the next free slot of a grid, never on top of another node.
        if (x === undefined || y === undefined) {
            x = 60 + (count % 4) * 260;
            y = 60 + Math.floor(count / 4) * 160;
        }
        const node = this.normalizeNode({
            id: this.nextNodeId(),
            type: this.resolveNodeType(type),
            x: Math.max(20, x),
            y: Math.max(20, y)
        });
        this.graph.nodes.push(node);
        this.selectedNodeId = node.id;
        this.pendingFocus = node.id;
        this.announce(`Added ${node.title}. Enter edits it.`);
        this.renderAll();
        this.notifyChange();
    }

    selectNode(id) {
        this.selectedNodeId = String(id || '');
        this.selectedConnectionId = '';
        this.renderNodes();
        this.renderConnections();
        this.renderStatus();
    }

    selectConnection(id) {
        this.selectedConnectionId = String(id || '');
        this.selectedNodeId = '';
        this.linking = null;
        this.renderNodes();
        this.renderConnections();
        this.renderStatus();
    }

    /** Whether a connection from one node to another is allowed by the types' `targets` (all types when a type names none). */
    canConnect(from, to) {
        if (!from || !to || from.id === to.id) return false;
        const targets = this.getTypeDef(from.type)?.targets;
        return !Array.isArray(targets) || targets.includes(to.type);
    }

    /** Draws (or moves) the connection of a branch; answers { ok, message }. */
    connect(fromId, branch, toId) {
        const from = this.getNode(fromId);
        const to = this.getNode(toId);
        if (!from || !to) return { ok: false, message: 'That node is not there.' };
        if (!this.canConnect(from, to)) {
            return { ok: false, message: `${from.title} (${this.getNodeTypeLabel(from.type)}) cannot flow to ${to.title} (${this.getNodeTypeLabel(to.type)}).` };
        }
        const existing = this.graph.connections.find((connection) => connection.from === fromId && connection.branch === branch);
        if (existing) existing.to = toId;
        else {
            this.graph.connections.push({ id: this.nextConnectionId(), from: fromId, to: toId, branch, condition: '' });
        }
        const labelled = this.getNodeBranches(from).length > 1;
        return { ok: true, message: `Connected ${from.title} to ${to.title}${labelled ? ` on ${branch}` : ''}.` };
    }

    completeConnection(to) {
        if (!this.linking || this.linking.from === to) return;
        const result = this.connect(this.linking.from, this.linking.branch || 'default', to);
        this.announce(result.message);
        if (!result.ok) {
            // A drag is over whatever it found; a keyboard connection stays, to be pointed at another node.
            if (this.linking.mode === 'drag') this.linking = null;
            this.renderAll();
            return;
        }
        // A keyboard connection leaves the focus where it began: the next C makes the next branch's.
        this.pendingFocus = this.linking.mode === 'key' ? this.linking.from : '';
        this.linking = null;
        this.renderAll();
        this.notifyChange();
    }

    removeSelectedConnection() {
        if (this.readonly) return;
        if (!this.selectedConnectionId) {
            this.renderStatus('Select a connection line before removing it.');
            return;
        }
        this.graph.connections = this.graph.connections.filter((connection) => connection.id !== this.selectedConnectionId);
        this.selectedConnectionId = '';
        this.renderAll();
        this.notifyChange();
    }

    openDialog(id) {
        if (this.readonly) return;
        const node = this.getNode(id);
        if (!node) return;
        this.editingNodeId = id;
        this.container.querySelector('[data-role="dialog-title"]').textContent = `Configure ${node.title}`;
        this.container.querySelector('[data-field="title"]').value = node.title;
        if (this.stepSearchEl) this.stepSearchEl.value = '';
        // Process steps are for a workflow that has a catalog of them; a node type with its own fields needs none.
        const hasSteps = this.steps.length > 0;
        this.container.querySelectorAll('[data-role="step-field"], [data-role="state-field"]').forEach((el) => { el.hidden = !hasSteps; });
        this.renderStepOptions(node.processStepId, '');
        this.serializedStateEl.value = node.serializedState || '';
        this.renderFields(node);
        this.renderLinks(node);
        this.modalEl.hidden = false;
        (this.fieldsEl?.querySelector('[data-role="field-input"]') || this.container.querySelector('[data-field="title"]')).focus();
    }

    /** The fields of the node's type, from templates: one control per field, filled with the node's values. */
    renderFields(node) {
        if (!this.fieldsEl) return;
        this.fieldsEl.replaceChildren();
        const fields = this.getTypeDef(node.type)?.fields;
        (Array.isArray(fields) ? fields : []).forEach((field) => {
            const name = String(field?.name || '').trim();
            if (!name) return;
            const kind = field.type === 'select' ? 'select' : field.type === 'textarea' ? 'textarea' : 'text';
            const fragment = this.cloneTemplate(`workflow-field-${kind}-template`);
            fragment.querySelector('[data-role="field-label"]').textContent = String(field.label || name) + (field.required ? ' (required)' : '');
            const input = fragment.querySelector('[data-role="field-input"]');
            input.dataset.fieldName = name;
            input.name = name;
            if (field.required) input.setAttribute('aria-required', 'true');
            if (field.placeholder && kind !== 'select') input.placeholder = String(field.placeholder);
            if (kind === 'text' && field.type === 'number') input.type = 'number';
            if (kind === 'text' && field.maxLength) input.maxLength = Number(field.maxLength) || 524288;
            const current = node.config?.[name] ?? (field.default == null ? '' : String(field.default));
            if (kind === 'select') {
                const options = Array.isArray(field.options) ? field.options : [];
                if (!field.required) {
                    const blank = this.cloneTemplate('workflow-step-option-template').querySelector('option');
                    blank.value = '';
                    blank.textContent = String(field.blank || 'Not set');
                    input.appendChild(blank);
                }
                options.forEach((option) => {
                    const value = typeof option === 'object' ? String(option.value) : String(option);
                    const label = typeof option === 'object' ? String(option.label || option.value) : String(option);
                    const el = this.cloneTemplate('workflow-step-option-template').querySelector('option');
                    el.value = value;
                    el.textContent = label;
                    input.appendChild(el);
                });
            }
            input.value = current;
            if (field.help) {
                const help = fragment.querySelector('[data-role="field-help"]');
                help.hidden = false;
                help.textContent = String(field.help);
                help.id = `workflow-help-${this.container.getAttribute('data-component-id')}-${this.fieldCounter += 1}`;
                input.setAttribute('aria-describedby', help.id);
            }
            this.fieldsEl.appendChild(fragment);
        });
    }

    /** One choice per branch of the node: where it flows to. The same connection a drag or C makes, for a person who does neither. */
    renderLinks(node) {
        if (!this.linksEl) return;
        this.linksEl.querySelectorAll('[data-role="link"]').forEach((el) => el.remove());
        const branches = this.getNodeBranches(node);
        const targets = this.graph.nodes.filter((other) => this.canConnect(node, other));
        this.linksEl.hidden = !branches.length || !targets.length;
        if (this.linksEl.hidden) return;
        branches.forEach((branch) => {
            const fragment = this.cloneTemplate('workflow-link-field-template');
            fragment.querySelector('[data-role="link-label"]').textContent = branches.length > 1 ? `On ${branch}` : 'Then';
            const select = fragment.querySelector('[data-role="link-select"]');
            select.dataset.branch = branch;
            const blank = this.cloneTemplate('workflow-step-option-template').querySelector('option');
            blank.value = '';
            blank.textContent = 'Nothing';
            select.appendChild(blank);
            targets.forEach((target) => {
                const option = this.cloneTemplate('workflow-step-option-template').querySelector('option');
                option.value = target.id;
                option.textContent = `${target.title} (${this.getNodeTypeLabel(target.type)})`;
                select.appendChild(option);
            });
            const current = this.graph.connections.find((c) => c.from === node.id && c.branch === branch);
            select.value = current ? current.to : '';
            this.linksEl.appendChild(fragment);
        });
    }

    renderStepOptions(selectedId = '', filter = '') {
        this.stepSelectEl.replaceChildren();
        const empty = this.cloneTemplate('workflow-step-option-template').querySelector('option');
        empty.value = '';
        empty.textContent = 'Select a process step';
        this.stepSelectEl.appendChild(empty);
        const query = String(filter || '').trim().toLowerCase();
        this.steps
            .filter((step) => !query
                || step.label.toLowerCase().includes(query)
                || String(step.description || '').toLowerCase().includes(query))
            .forEach((step) => {
                const option = this.cloneTemplate('workflow-step-option-template').querySelector('option');
                option.value = step.id;
                option.textContent = step.label;
                option.selected = step.id === selectedId;
                this.stepSelectEl.appendChild(option);
            });
    }

    handleStepSearch() {
        this.renderStepOptions(this.stepSelectEl.value, this.stepSearchEl?.value || '');
    }

    applySelectedStepToDialog() {
        const step = this.getStep(this.stepSelectEl.value);
        this.serializedStateEl.value = step?.serializedState || '';
    }

    handleDialogSubmit(event) {
        event.preventDefault();
        const node = this.getNode(this.editingNodeId);
        if (!node) return;
        const title = this.container.querySelector('[data-field="title"]').value.trim();
        const step = this.getStep(this.stepSelectEl.value);
        node.title = title || node.title;
        if (this.steps.length) {
            node.processStepId = step?.id || '';
            node.processStepLabel = step?.label || '';
            node.serializedState = step?.serializedState || '';
        }
        this.fieldsEl?.querySelectorAll('[data-field-name]').forEach((input) => {
            const value = String(input.value || '').trim();
            if (value) node.config[input.dataset.fieldName] = value;
            else delete node.config[input.dataset.fieldName];
        });
        const refused = [];
        if (this.linksEl && !this.linksEl.hidden) {
            this.linksEl.querySelectorAll('[data-role="link-select"]').forEach((select) => {
                const branch = select.dataset.branch;
                if (!select.value) {
                    this.graph.connections = this.graph.connections.filter((c) => !(c.from === node.id && c.branch === branch));
                    return;
                }
                const result = this.connect(node.id, branch, select.value);
                if (!result.ok) refused.push(result.message);
            });
        }
        const id = node.id;
        this.closeDialog();
        this.pendingFocus = id;
        if (refused.length) this.announce(refused.join(' '));
        this.renderAll();
        this.notifyChange();
    }

    closeDialog() {
        const id = this.editingNodeId;
        this.modalEl.hidden = true;
        this.editingNodeId = '';
        // Back where the person was.
        if (id) this.nodesEl?.querySelector(`[data-node-id="${CSS.escape(id)}"]`)?.focus();
    }

    deleteNode(id) {
        if (this.readonly || !id) return;
        this.graph.nodes = this.graph.nodes.filter((node) => node.id !== id);
        this.graph.connections = this.graph.connections.filter((connection) => connection.from !== id && connection.to !== id);
        if (this.selectedNodeId === id) this.selectedNodeId = '';
        this.renderAll();
        this.notifyChange();
    }

    deleteEditingNode() {
        if (this.readonly || !this.editingNodeId) return;
        const id = this.editingNodeId;
        this.closeDialog();
        this.deleteNode(id);
    }

    disconnectEditingNode() {
        if (this.readonly) return;
        if (!this.editingNodeId) return;
        this.graph.connections = this.graph.connections.filter((connection) => connection.from !== this.editingNodeId);
        this.closeDialog();
        this.renderAll();
        this.notifyChange();
    }

    autoLayout() {
        if (this.readonly) return;
        const levels = this.computeLevels();
        const rows = {};
        this.graph.nodes.forEach((node) => {
            const level = levels[node.id] ?? 0;
            if (!rows[level]) rows[level] = [];
            rows[level].push(node);
        });
        Object.keys(rows).forEach((levelKey) => {
            rows[levelKey].forEach((node, index) => {
                node.x = 60 + Number(levelKey) * 280;
                node.y = 60 + index * 170;
            });
        });
        this.renderAll();
        this.notifyChange();
    }

    computeLevels() {
        const levels = {};
        const incoming = new Map(this.graph.nodes.map((node) => [node.id, 0]));
        this.graph.connections.forEach((connection) => {
            incoming.set(connection.to, (incoming.get(connection.to) || 0) + 1);
        });
        const queue = this.graph.nodes.filter((node) => (incoming.get(node.id) || 0) === 0).map((node) => node.id);
        if (!queue.length && this.graph.nodes[0]) queue.push(this.graph.nodes[0].id);
        queue.forEach((id) => { levels[id] = 0; });
        while (queue.length) {
            const id = queue.shift();
            this.graph.connections.filter((connection) => connection.from === id).forEach((connection) => {
                const nextLevel = (levels[id] || 0) + 1;
                if (levels[connection.to] == null || levels[connection.to] < nextLevel) {
                    levels[connection.to] = nextLevel;
                    queue.push(connection.to);
                }
            });
        }
        return levels;
    }

    exportWorkflow() {
        this.renderJson();
        this.dispatchWorkflowEvent('workflowexport');
    }

    importWorkflow() {
        if (this.readonly) return;
        const payload = this.parseJson(this.jsonEl?.value || '');
        if (!payload) {
            this.renderStatus('Import failed: invalid JSON.');
            this.validation = {
                valid: false,
                issues: [{ code: 'invalid_json', message: 'Import failed: invalid JSON.' }]
            };
            this.renderIssues();
            return;
        }
        const validation = this.validatePayloadShape(payload);
        if (!validation.valid) {
            this.validation = validation;
            this.renderIssues();
            this.renderStatus('Import failed: workflow schema is invalid.');
            this.dispatchValidationEvent(validation);
            return;
        }
        this.graph = this.normalizeGraph(payload);
        this.linking = null;
        this.selectedNodeId = '';
        this.selectedConnectionId = '';
        this.validation = this.validateWorkflow();
        this.renderAll();
        this.notifyChange();
    }

    clearWorkflow() {
        if (this.readonly) return;
        this.graph = this.createEmptyGraph();
        this.linking = null;
        this.selectedNodeId = '';
        this.selectedConnectionId = '';
        this.renderAll();
        this.notifyChange();
    }

    // -------------------------------------------------------------------------
    // Save + history (undo/redo)
    // -------------------------------------------------------------------------

    /** Validate and emit a cancelable `workflowsave` — the host persists the exported graph. */
    saveWorkflow() {
        this.validation = this.validateWorkflow();
        this.renderIssues();
        this.renderStatus(this.validation.valid
            ? 'Workflow ready to save.'
            : 'Workflow has validation issues.');
        this.element.dispatchEvent(new CustomEvent('workflowsave', {
            detail: { workflow: this.exportGraph(), validation: this.validation },
            cancelable: true,
            bubbles: true
        }));
    }

    /** Record a change: snapshot for undo, then notify listeners. */
    notifyChange() {
        if (this.externalIssues.length) {
            this.externalIssues = [];
            this.renderIssues();
        }
        this.pushHistory();
        this.dispatchWorkflowEvent('workflowchange');
    }

    pushHistory() {
        if (this.isApplyingHistory) return;
        const snapshot = JSON.stringify(this.exportGraph());
        // Drop any redo tail, append, and cap the stack depth.
        this.history = this.history.slice(0, this.historyIndex + 1);
        this.history.push(snapshot);
        if (this.history.length > this.maxHistory) this.history.shift();
        this.historyIndex = this.history.length - 1;
        this.updateUndoRedoState();
    }

    undo() {
        if (this.readonly) return;
        if (this.historyIndex <= 0) {
            this.renderStatus('Nothing to undo.');
            return;
        }
        this.historyIndex -= 1;
        this.applyHistorySnapshot(this.history[this.historyIndex]);
    }

    redo() {
        if (this.readonly) return;
        if (this.historyIndex >= this.history.length - 1) {
            this.renderStatus('Nothing to redo.');
            return;
        }
        this.historyIndex += 1;
        this.applyHistorySnapshot(this.history[this.historyIndex]);
    }

    applyHistorySnapshot(snapshot) {
        this.isApplyingHistory = true;
        try {
            this.graph = this.normalizeGraph(this.parseJson(snapshot) || this.createEmptyGraph());
            this.selectedNodeId = '';
            this.selectedConnectionId = '';
            this.linking = null;
            this.renderAll();
            this.dispatchWorkflowEvent('workflowchange');
        } finally {
            this.isApplyingHistory = false;
        }
        this.updateUndoRedoState();
    }

    updateUndoRedoState() {
        if (this.undoBtn) this.undoBtn.disabled = this.readonly || this.historyIndex <= 0;
        if (this.redoBtn) this.redoBtn.disabled = this.readonly || this.historyIndex >= this.history.length - 1;
    }

    validateAndReport() {
        this.validation = this.validateWorkflow();
        this.renderIssues();
        this.renderStatus(this.validation.valid ? 'Workflow validation passed.' : 'Workflow validation found issues.');
        this.dispatchValidationEvent(this.validation);
        return this.validation;
    }

    validatePayloadShape(payload = {}) {
        const issues = [];
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            issues.push({ code: 'payload_type', message: 'Workflow import must be a JSON object.' });
        }
        if (payload.nodes != null && !Array.isArray(payload.nodes)) {
            issues.push({ code: 'nodes_type', message: 'Workflow nodes must be an array.' });
        }
        if (payload.connections != null && !Array.isArray(payload.connections)) {
            issues.push({ code: 'connections_type', message: 'Workflow connections must be an array.' });
        }
        (Array.isArray(payload.nodes) ? payload.nodes : []).forEach((node, index) => {
            if (!node || typeof node !== 'object' || Array.isArray(node)) {
                issues.push({ code: 'node_type', message: `Node ${index + 1} must be an object.` });
                return;
            }
            if (node.id != null && String(node.id).trim() === '') {
                issues.push({ code: 'node_id', message: `Node ${index + 1} has an empty id.` });
            }
        });
        (Array.isArray(payload.connections) ? payload.connections : []).forEach((connection, index) => {
            if (!connection || typeof connection !== 'object' || Array.isArray(connection)) {
                issues.push({ code: 'connection_type', message: `Connection ${index + 1} must be an object.` });
            }
        });
        return { valid: issues.length === 0, issues };
    }

    validateWorkflow(graph = this.graph) {
        const issues = [];
        const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
        const connections = Array.isArray(graph.connections) ? graph.connections : [];
        const nodeIds = new Set();

        nodes.forEach((node) => {
            if (!node.id) {
                issues.push({ code: 'missing_node_id', message: 'A node is missing an id.' });
                return;
            }
            if (nodeIds.has(node.id)) {
                issues.push({ code: 'duplicate_node_id', message: `Duplicate node id: ${node.id}.`, nodeId: node.id });
            }
            nodeIds.add(node.id);
            if (this.requireProcessSteps && !node.processStepId) {
                issues.push({ code: 'missing_process_step', message: `${node.title || node.id} has no process step selected.`, nodeId: node.id });
            }
            // Branch validation, generic over each node type's declared branches. A multi-branch
            // node (a gate) must have a connection for every declared branch, and no connection may
            // use an undeclared branch.
            const declaredBranches = this.getNodeBranches(node);
            const outgoing = connections.filter((connection) => connection.from === node.id);
            const usedBranches = new Set(outgoing.map((connection) => connection.branch));
            const optional = this.getTypeDef(node.type)?.optionalBranches;
            if (declaredBranches.length > 1) {
                declaredBranches.forEach((branch) => {
                    if (Array.isArray(optional) && optional.includes(branch)) return;
                    if (!usedBranches.has(branch)) {
                        issues.push({ code: 'missing_branch', message: `${node.title || node.id} is missing a "${branch}" branch.`, nodeId: node.id });
                    }
                });
            }
            // The type's own fields: a required one must be given. (What the values mean is for the host and the engine behind it.)
            (this.getTypeDef(node.type)?.fields || []).forEach((field) => {
                if (field?.required && !String(node.config?.[field.name] || '').trim()) {
                    issues.push({ code: 'missing_field', message: `${node.title || node.id}: ${field.label || field.name} is required.`, nodeId: node.id });
                }
            });
            outgoing.forEach((connection) => {
                const target = this.getNode(connection.to);
                if (target && !this.canConnect(node, target)) {
                    issues.push({ code: 'target_type', message: `${node.title || node.id} cannot flow to ${target.title || target.id}.`, nodeId: node.id, connectionId: connection.id });
                }
                if (!declaredBranches.includes(connection.branch)) {
                    issues.push({ code: 'unknown_branch', message: `${node.title || node.id} has a connection on an undeclared branch "${connection.branch}".`, connectionId: connection.id });
                }
            });
        });

        connections.forEach((connection) => {
            if (!nodeIds.has(connection.from)) {
                issues.push({ code: 'missing_connection_source', message: `Connection ${connection.id} has an unknown source node.`, connectionId: connection.id });
            }
            if (!nodeIds.has(connection.to)) {
                issues.push({ code: 'missing_connection_target', message: `Connection ${connection.id} has an unknown target node.`, connectionId: connection.id });
            }
        });

        const startNodes = nodes.filter((node) => !connections.some((connection) => connection.to === node.id));
        if (this.requireSingleStart && nodes.length > 0 && startNodes.length !== 1) {
            issues.push({ code: 'start_node_count', message: `Workflow must have exactly one start node; found ${startNodes.length}.` });
        }

        if (!this.allowCycles && this.hasCycle(nodes, connections)) {
            issues.push({ code: 'cycle_detected', message: 'Workflow contains a cycle.' });
        }

        return { valid: issues.length === 0, issues };
    }

    hasCycle(nodes = [], connections = []) {
        const visiting = new Set();
        const visited = new Set();
        const adjacency = new Map(nodes.map((node) => [node.id, []]));
        connections.forEach((connection) => {
            if (adjacency.has(connection.from)) adjacency.get(connection.from).push(connection.to);
        });

        const visit = (id) => {
            if (visiting.has(id)) return true;
            if (visited.has(id)) return false;
            visiting.add(id);
            const cyclic = (adjacency.get(id) || []).some((next) => visit(next));
            visiting.delete(id);
            visited.add(id);
            return cyclic;
        };

        return nodes.some((node) => visit(node.id));
    }

    exportGraph() {
        return JSON.parse(JSON.stringify(this.graph));
    }

    dispatchWorkflowEvent(name) {
        this.element.dispatchEvent(new CustomEvent(name, {
            detail: { workflow: this.exportGraph() },
            cancelable: true,
            bubbles: true
        }));
    }

    dispatchValidationEvent(validation) {
        this.element.dispatchEvent(new CustomEvent('workflowvalidate', {
            detail: {
                workflow: this.exportGraph(),
                validation
            },
            cancelable: true,
            bubbles: true
        }));
    }

    getNode(id) {
        return this.graph.nodes.find((node) => node.id === String(id || '')) || null;
    }

    getConnection(id) {
        return this.graph.connections.find((connection) => connection.id === String(id || '')) || null;
    }

    getStep(id) {
        return this.steps.find((step) => step.id === String(id || '')) || null;
    }

    nextNodeId() {
        let index = this.graph.nodes.length + 1;
        let id = `node_${index}`;
        const used = new Set(this.graph.nodes.map((node) => node.id));
        while (used.has(id)) {
            index += 1;
            id = `node_${index}`;
        }
        return id;
    }

    nextConnectionId() {
        let index = this.graph.connections.length + 1;
        let id = `connection_${index}`;
        const used = new Set(this.graph.connections.map((connection) => connection.id));
        while (used.has(id)) {
            index += 1;
            id = `connection_${index}`;
        }
        return id;
    }

    cloneTemplate(id) {
        const template = TemplateRegistry.getTemplate(id);
        if (!(template instanceof HTMLTemplateElement)) {
            throw new Error(`Template "${id}" not found`);
        }
        return template.content.cloneNode(true);
    }

    destroy() {
        this.element?.removeEventListener('click', this.boundClick);
        this.element?.removeEventListener('pointerdown', this.boundPointerDown);
        this.element?.removeEventListener('dragstart', this.boundDragStart);
        this.element?.removeEventListener('pointerenter', this.boundPointerEnter);
        this.element?.removeEventListener('pointerleave', this.boundPointerLeave);
        document.removeEventListener('pointermove', this.boundPointerMove);
        document.removeEventListener('pointerup', this.boundPointerUp);
        document.removeEventListener('keydown', this.boundKeyDown);
        this.nodesEl?.removeEventListener('keydown', this.boundNodeKeyDown);
        this.stageEl?.removeEventListener('wheel', this.boundWheel);
        this.dialogEl?.removeEventListener('keydown', this.boundDialogKeyDown);
        this.stageEl?.removeEventListener('dragover', this.boundDragOver);
        this.stageEl?.removeEventListener('drop', this.boundDrop);
        this.dialogEl?.removeEventListener('submit', this.boundSubmit);
        this.stepSelectEl?.removeEventListener('change', this.boundStepChange);
        this.stepSearchEl?.removeEventListener('input', this.boundStepSearch);
        super.destroy();
    }
}

if (typeof window !== 'undefined') {
    window.WorkflowComponent = WorkflowComponent;
}

export { WorkflowComponent };
