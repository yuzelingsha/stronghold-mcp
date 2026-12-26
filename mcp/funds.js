// Match the game's end-of-preparation rule using this seat's current command.
export function fundsAfterPrep(data, bandId, effectId, vanilla) {
  if (vanilla === false || !bandId || !data.config || !data.bands) return 'unknown';
  const band = data.bands[bandId];
  if (effectId) {
    const skill = Object.values(data.bands).flatMap(row => row.skills ?? []).find(row => row.effectId === effectId);
    if (!Array.isArray(skill?.buffs)) return 'unknown';
    return skill.buffs.some(buff => buff.key === 'coin_carry_over') ? 'carry' : 'reset';
  }
  if (!band) return 'unknown';
  if (data.config.version) {
    // A versioned strategy with a command needs the live effect to distinguish a swapped command.
    if (band.skills?.length) return 'unknown';
    return band.buffs?.some(buff => buff.key === 'coin_carry_over') ? 'carry' : 'reset';
  }
  const keep = data.config.economy?.leftoverFundsKeptByBands ?? ['band_cannot'];
  return keep.includes(bandId) || keep.includes(band.effectRef) ? 'carry' : 'reset';
}

export function fundsNote(amount, rule) {
  if (rule === 'carry') return `剩余 ${amount} 资金可带入下一回合。`;
  if (rule === 'reset') return `剩余 ${amount} 资金在本次休整结束时清零。`;
  return `剩余 ${amount} 资金，本局的结转规则未知。`;
}
