// Ribbon group registry, loaded with the runtime (the ribbon component itself is lazy),
// so an application can register its groups before any ribbon exists on the page.
const groups = new Map();

export const RibbonRegistry = {
    registerGroup(name, descriptor) {
        groups.set(String(name), descriptor);
    },
    unregisterGroup(name) {
        groups.delete(String(name));
    },
    getGroup(name) {
        return groups.get(String(name)) || null;
    }
};

if (typeof window !== 'undefined') window.HoliRibbon = RibbonRegistry;
