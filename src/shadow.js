// Label shadow pullback: smart degen/KOL/fee claim hanya dicatat,
// tidak dibaca gerbang. Fee claim belum ada sumber event di play ini,
// jadi labelnya null/tidak terukur, bukan 0.
export function buildShadowLabel(c, ev) {
  return {
    depthPct: ev?.depthPct ?? null,
    supportTouches: ev?.support?.touches ?? null,
    smartDegenCount: c.shadow?.smartDegenCount ?? null,
    renownedCount: c.shadow?.renownedCount ?? null,
    feeClaim: c.shadow?.feeClaim ?? null,
    rugRatio: c.shadow?.rugRatio ?? null,
  };
}
function group(trades) {
  const nets = trades.map(p => p.netPct);
  return { n: trades.length,
    expectancyPct: nets.length ? nets.reduce((a, b) => a + b, 0) / nets.length : null,
    wr: nets.length ? trades.filter(p => p.netPct > 0).length / nets.length * 100 : null };
}
export function shadowStats(state) {
  const closed = (state.closed || []).filter(p => !p.corrupt && Number.isFinite(p.netPct));
  const labeled = closed.filter(p => p.shadow);
  const has = (p, k) => p.shadow?.[k] != null && p.shadow[k] > 0;
  const none = (p, k) => p.shadow?.[k] === 0;
  const groups = {
    smart: { ada: group(labeled.filter(p => has(p, 'smartDegenCount'))),
      tidak: group(labeled.filter(p => none(p, 'smartDegenCount'))),
      tidak_terukur: group(labeled.filter(p => p.shadow?.smartDegenCount == null)) },
    kol: { ada: group(labeled.filter(p => has(p, 'renownedCount'))),
      tidak: group(labeled.filter(p => none(p, 'renownedCount'))) },
    depth: { dangkal: group(labeled.filter(p => p.shadow.depthPct < 40)),
      dalam: group(labeled.filter(p => p.shadow.depthPct >= 40)) },
  };
  const smallGroups = [];
  for (const [a, gs] of Object.entries(groups)) for (const [b, g] of Object.entries(gs)) {
    if (g.n > 0 && g.n < 30) smallGroups.push(`${a}.${b} n=${g.n}`);
  }
  return { labeled: labeled.length, validClosed: closed.length,
    unlabeled: closed.length - labeled.length, groups,
    smallSample: smallGroups.length > 0, smallGroups };
}
