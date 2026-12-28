# Ribbon

An office-style ribbon: tabs, each holding groups of commands. Generic and extensible; the commands belong to the application.

```html
<ribbon>
  <ribbon-tab name="home" label="Home">
    <ribbon-group label="Font">
      <ribbon-button command="bold" icon="B" label="Bold" toggle></ribbon-button>
      <ribbon-split command="align" label="Align"><ribbon-item command="align" value="left" label="Left"></ribbon-item></ribbon-split>
      <ribbon-separator></ribbon-separator>
    </ribbon-group>
    <ribbon-group use="clipboard"></ribbon-group>
    <ribbon-group src="/apps/dox/groups.html#paragraph"></ribbon-group>
  </ribbon-tab>
  <ribbon-tab name="table" label="Table Design" contextual></ribbon-tab>
</ribbon>
```

- `size="large"` stacks icon over label; `toggle` makes a pressed/unpressed button; `contextual` tabs start hidden.
- `collapse-below="720"` (px): narrower than that, labels are hidden and only icons show.

## Extending

- `HoliRibbon.registerGroup(name, {label, items:[{type, command, label, icon, size, toggle, value, items}]})`, then `<ribbon-group use="name">`.
- `<ribbon-group src="url#id">`: an application ships its groups as an HTML fragment; the ribbon fetches it and adopts the element with that id.
- `el.ribbon.addTab(name, label, {contextual})`, `el.ribbon.addGroup(tab, nameOrDescriptorOrElement)`.

## Events and state

- `ribbon-command` on the element, `detail = {command, value, source}`; for a toggle `value` is the new pressed state.
- `ribbon-tab`, `detail = {name}`.
- `el.ribbon.setState(command, {active, disabled, value})` reflects application state on every control bound to the command.
- `showTab(name, select)`, `hideTab(name)`, `selectTab(name)`.

Keyboard: Left/Right move between tabs, Escape closes a split menu.
