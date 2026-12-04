// Native desk section: the independent calculation desk (calculation-panel.mjs, with its five no-code forms) shown inside
// the shared sub-navigation. The desk is imported only when this section opens and is not changed; its own page at
// #/calculations stays exactly as it was.
export async function mount(ctx, host) {
  const { h } = ctx;
  const holder = h('div', { 'data-testid': 'pc-desk' });
  host.replaceChildren(holder);
  const native = await import('./calculation-panel.mjs');
  const result = await native.render(holder);
  if (result?.ok === false) ctx.say('alert', `The native desk could not start: ${result.error}`);
  // the desk brings its own heading, so this page has exactly one h1
  return {
    destroy() { try { holder.replaceChildren(); } catch { /* the page is gone */ } },
  };
}
