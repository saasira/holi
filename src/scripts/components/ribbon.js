import { Component } from './component.js';
import { TemplateRegistry } from '../utils/template_registry.js';
import { RibbonRegistry } from '../utils/ribbon_registry.js';

/**
 * Ribbon: tabs of command groups, as in an office suite.
 *
 * Authoring markup (all children are optional and may come later through the API):
 *   <ribbon>
 *     <ribbon-tab name="home" label="Home" [contextual]>
 *       <ribbon-group label="Clipboard">
 *         <ribbon-button command="paste" icon="P" label="Paste" size="large"></ribbon-button>
 *         <ribbon-button command="bold" icon="B" label="Bold" toggle></ribbon-button>
 *         <ribbon-split command="paste" label="Paste"><ribbon-item command="paste-text" label="Text only"></ribbon-item></ribbon-split>
 *         <ribbon-separator></ribbon-separator>
 *       </ribbon-group>
 *       <ribbon-group use="clipboard"></ribbon-group>          registered with Ribbon.registerGroup
 *       <ribbon-group src="/apps/dox/groups.html#font"></ribbon-group>   a fragment an app ships
 *     </ribbon-tab>
 *   </ribbon>
 *
 * Events (on the ribbon element): ribbon-command {command, value, source}, ribbon-tab {name}.
 * API: setState(command, {active, disabled, value}), showTab(name), hideTab(name), selectTab(name),
 *      addTab(name, label, {contextual}), addGroup(tab, group), HoliRibbon.registerGroup(name, descriptor) (a registry loaded with the runtime).
 */
const text = (value) => String(value ?? '');

class RibbonComponent extends Component {
    static get selector() {
        return 'ribbon';
    }

    static get library() {
        return 'holi';
    }

    static get componentName() {
        return 'ribbon';
    }

    static templateId = 'ribbon-template';

    /** Register a reusable group: {label, items:[{command,label,icon,size,toggle,items:[...]}]} */
    static registerGroup(name, descriptor) {
        RibbonRegistry.registerGroup(name, descriptor);
    }

    static unregisterGroup(name) {
        RibbonRegistry.unregisterGroup(name);
    }

    static getGroup(name) {
        return RibbonRegistry.getGroup(name);
    }

    constructor(container, options = {}) {
        super(container, options);
        this.templateId = RibbonComponent.templateId;
        this.collapseBreakpoint = Number(container.getAttribute('collapse-below')) || 720;
        this.tabButtons = new Map();
        this.panels = new Map();
        this.activeTab = '';
        this.openMenu = null;
        this.resizeObserver = null;
        this.boundOutsideClick = (event) => {
            if (this.openMenu && !this.openMenu.parentElement.contains(event.target)) this.closeMenu();
        };
        Object.defineProperty(container, 'ribbon', { value: this, configurable: true });
        this.init();
    }

    async init() {
        this.validateStructure();
        await this.render();
        this.bindEvents();
    }

    async render() {
        const sourceTabs = Array.from(this.container.querySelectorAll(':scope > ribbon-tab'));
        sourceTabs.forEach((tab) => tab.remove());
        await super.render();
        this.element = this.container.querySelector('.holi-ribbon');
        this.tabStrip = this.container.querySelector('[data-role="tabs"]');
        this.body = this.container.querySelector('[data-role="body"]');

        for (const source of sourceTabs) {
            await this.adoptTab(source);
        }
        const wanted = this.container.getAttribute('active') || '';
        const first = this.firstVisibleTab();
        this.selectTab(this.panels.has(wanted) ? wanted : first);
        this.applyCollapse();
    }

    bindEvents() {
        this.element.addEventListener('click', (event) => this.onClick(event));
        this.element.addEventListener('keydown', (event) => this.onKeydown(event));
        document.addEventListener('click', this.boundOutsideClick);
        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(() => this.applyCollapse());
            this.resizeObserver.observe(this.container);
        }
    }

    destroy() {
        document.removeEventListener('click', this.boundOutsideClick);
        this.resizeObserver?.disconnect();
        super.destroy?.();
    }

    /** Events leave from the <ribbon> element itself and bubble, so an application listens on it or above. */
    dispatchEvent(eventName, detail = {}) {
        this.container.dispatchEvent(new CustomEvent(eventName, { detail, bubbles: true }));
    }

    // ---- structure -------------------------------------------------------

    firstVisibleTab() {
        for (const [name, button] of this.tabButtons) {
            if (!button.hidden) return name;
        }
        return '';
    }

    cloneTemplate(id) {
        const template = TemplateRegistry.getTemplate(id);
        if (!template || !template.content) throw new Error(`Template "${id}" not found`);
        return template.content.firstElementChild.cloneNode(true);
    }

    async adoptTab(source) {
        const name = source.getAttribute('name') || `tab${this.panels.size + 1}`;
        const label = source.getAttribute('label') || name;
        const panel = this.addTab(name, label, { contextual: source.hasAttribute('contextual') });
        const children = Array.from(source.children);
        for (const child of children) {
            if (child.localName === 'ribbon-group') {
                await this.adoptGroup(panel, child);
            }
        }
    }

    addTab(name, label, options = {}) {
        if (this.panels.has(name)) return this.panels.get(name);
        const button = this.cloneTemplate('ribbon-tab-template');
        button.textContent = label || name;
        button.dataset.tab = name;
        button.id = `${this.container.getAttribute('data-component-id')}-tab-${name}`;
        const panel = document.createElement('div');
        panel.className = 'holi-ribbon-panel';
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', button.id);
        panel.dataset.tab = name;
        panel.hidden = true;
        if (options.contextual) {
            button.dataset.contextual = 'true';
            button.hidden = true;
        }
        this.tabStrip.appendChild(button);
        this.body.appendChild(panel);
        this.tabButtons.set(name, button);
        this.panels.set(name, panel);
        return panel;
    }

    /** Add a group to a tab: a descriptor object, a registered name, or an element. */
    async addGroup(tabName, group) {
        const panel = this.panels.get(tabName);
        if (!panel) throw new Error(`Ribbon has no tab "${tabName}"`);
        if (typeof group === 'string') {
            const descriptor = RibbonComponent.getGroup(group);
            if (!descriptor) throw new Error(`Ribbon group "${group}" is not registered`);
            return this.buildGroup(panel, descriptor);
        }
        if (group instanceof Element) return this.adoptGroup(panel, group);
        return this.buildGroup(panel, group);
    }

    async adoptGroup(panel, source) {
        const use = source.getAttribute('use');
        if (use) {
            const descriptor = RibbonComponent.getGroup(use);
            if (!descriptor) throw new Error(`Ribbon group "${use}" is not registered`);
            return this.buildGroup(panel, descriptor);
        }
        const src = source.getAttribute('src');
        if (src) {
            const fragment = await this.loadGroupFragment(src);
            if (fragment) return this.adoptGroup(panel, fragment);
            return null;
        }
        return this.buildGroup(panel, this.describeGroup(source));
    }

    /** Fetch an app-owned fragment holding <ribbon-group> elements; "file.html#id" selects one by id. */
    async loadGroupFragment(src) {
        const [url, id] = src.split('#');
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Ribbon group "${src}" failed: ${response.status}`);
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        return id ? doc.getElementById(id) : doc.querySelector('ribbon-group');
    }

    describeGroup(source) {
        return {
            label: source.getAttribute('label') || '',
            items: Array.from(source.children).map((child) => this.describeItem(child)).filter(Boolean)
        };
    }

    describeItem(el) {
        const kind = el.localName;
        if (kind === 'ribbon-separator') return { type: 'separator' };
        if (kind !== 'ribbon-button' && kind !== 'ribbon-split' && kind !== 'ribbon-item') return null;
        const item = {
            type: kind === 'ribbon-split' ? 'split' : 'button',
            command: el.getAttribute('command') || '',
            label: el.getAttribute('label') || el.textContent.trim(),
            icon: el.getAttribute('icon') || '',
            size: el.getAttribute('size') || 'small',
            toggle: el.hasAttribute('toggle'),
            title: el.getAttribute('title') || '',
            value: el.getAttribute('value')
        };
        if (kind === 'ribbon-split') {
            item.items = Array.from(el.children).map((child) => this.describeItem(child)).filter(Boolean);
        }
        return item;
    }

    buildGroup(panel, descriptor) {
        const group = this.cloneTemplate('ribbon-group-template');
        const items = group.querySelector('[data-role="items"]');
        group.querySelector('[data-role="label"]').textContent = descriptor.label || '';
        group.setAttribute('aria-label', descriptor.label || 'group');
        for (const item of descriptor.items || []) {
            const node = this.buildItem(item);
            if (node) items.appendChild(node);
        }
        panel.appendChild(group);
        return group;
    }

    buildItem(item) {
        if (item.type === 'separator') {
            const separator = document.createElement('span');
            separator.className = 'holi-ribbon-separator';
            separator.setAttribute('role', 'separator');
            return separator;
        }
        const root = this.cloneTemplate(item.type === 'split' ? 'ribbon-split-template' : 'ribbon-button-template');
        const button = root.matches('button') ? root : root.querySelector('button.holi-ribbon-button');
        this.fillButton(button, item);
        if (item.type === 'split') {
            root.dataset.size = item.size || 'small';
            const menu = this.cloneTemplate('ribbon-menu-template');
            for (const sub of item.items || []) {
                const entry = this.cloneTemplate('ribbon-menu-item-template');
                this.fillButton(entry, sub);
                entry.textContent = sub.label || sub.command;
                menu.appendChild(entry);
            }
            root.appendChild(menu);
        }
        return root;
    }

    fillButton(button, item) {
        button.dataset.command = item.command || '';
        if (item.value !== null && item.value !== undefined) button.dataset.value = item.value;
        button.dataset.size = item.size || 'small';
        if (item.toggle) {
            button.dataset.toggle = 'true';
            button.setAttribute('aria-pressed', 'false');
        }
        const label = button.querySelector('[data-role="label"]');
        const icon = button.querySelector('[data-role="icon"]');
        if (label) label.textContent = item.label || '';
        if (icon) icon.textContent = item.icon || '';
        const title = item.title || item.label || item.command;
        if (title) button.title = title;
        if (!item.label) button.setAttribute('aria-label', item.command || '');
    }

    // ---- interaction -----------------------------------------------------

    onClick(event) {
        const target = event.target.closest('[data-action]');
        if (!target || !this.element.contains(target)) return;
        const action = target.dataset.action;
        if (action === 'tab') {
            this.selectTab(target.dataset.tab);
        } else if (action === 'menu') {
            this.toggleMenu(target);
        } else if (action === 'command') {
            this.runCommand(target);
        }
    }

    onKeydown(event) {
        if (event.key === 'Escape') {
            this.closeMenu();
            return;
        }
        const tab = event.target.closest?.('[data-action="tab"]');
        if (!tab || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return;
        const visible = Array.from(this.tabButtons.values()).filter((button) => !button.hidden);
        const at = visible.indexOf(tab);
        const next = visible[(at + (event.key === 'ArrowRight' ? 1 : visible.length - 1)) % visible.length];
        next.focus();
        this.selectTab(next.dataset.tab);
        event.preventDefault();
    }

    runCommand(button) {
        if (button.disabled) return;
        const command = button.dataset.command;
        if (!command) return;
        let value = button.dataset.value ?? null;
        if (button.dataset.toggle === 'true') {
            const next = button.getAttribute('aria-pressed') !== 'true';
            this.applyState(button, { active: next });
            value = next;
        }
        this.closeMenu();
        this.dispatchEvent('ribbon-command', { command, value, source: button });
    }

    toggleMenu(caret) {
        const menu = caret.parentElement.querySelector('.holi-ribbon-menu');
        const wasOpen = this.openMenu === menu;
        this.closeMenu();
        if (!menu || wasOpen) return;
        menu.hidden = false;
        caret.setAttribute('aria-expanded', 'true');
        this.openMenu = menu;
    }

    closeMenu() {
        if (!this.openMenu) return;
        this.openMenu.hidden = true;
        this.openMenu.parentElement.querySelector('.holi-ribbon-caret')?.setAttribute('aria-expanded', 'false');
        this.openMenu = null;
    }

    selectTab(name) {
        if (!this.panels.has(name)) return;
        this.activeTab = name;
        for (const [key, button] of this.tabButtons) {
            const selected = key === name;
            button.setAttribute('aria-selected', selected ? 'true' : 'false');
            button.tabIndex = selected ? 0 : -1;
            this.panels.get(key).hidden = !selected;
        }
        this.closeMenu();
        this.dispatchEvent('ribbon-tab', { name });
    }

    showTab(name, select = false) {
        const button = this.tabButtons.get(name);
        if (!button) return;
        button.hidden = false;
        if (select) this.selectTab(name);
    }

    hideTab(name) {
        const button = this.tabButtons.get(name);
        if (!button) return;
        button.hidden = true;
        if (this.activeTab === name) this.selectTab(this.firstVisibleTab());
    }

    // ---- state -----------------------------------------------------------

    applyState(button, state) {
        if ('active' in state) {
            button.setAttribute('aria-pressed', state.active ? 'true' : 'false');
            button.classList.toggle('is-active', !!state.active);
        }
        if ('disabled' in state) {
            button.disabled = !!state.disabled;
        }
        if ('value' in state) {
            button.dataset.value = text(state.value);
        }
    }

    /** Reflect app state on every control bound to a command. */
    setState(command, state = {}) {
        const buttons = this.element.querySelectorAll('[data-command]');
        buttons.forEach((button) => {
            if (button.dataset.command === command) this.applyState(button, state);
        });
    }

    // ---- responsive ------------------------------------------------------

    applyCollapse() {
        if (!this.element) return;
        const width = this.container.getBoundingClientRect().width;
        const collapsed = width > 0 && width < this.collapseBreakpoint;
        this.element.dataset.collapsed = collapsed ? 'true' : 'false';
    }
}

export { RibbonComponent };
