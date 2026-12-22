export type RecorderPane="signals"|"inspector";
export const PANE_DEFAULT={signals:212,inspector:320} as const;
/** Width math is pure and used only on explicit splitter interaction.
 * At compact widths dock layout takes over and splitters disappear. */
export function boundedRecorderPane(
  pane:RecorderPane,requested:number,containerWidth:number,otherPaneWidth:number,
):number{
  const minimum=pane==="signals"?166:258;
  const maximum=pane==="signals"?348:468;
  const room=Math.max(minimum,Math.floor(containerWidth-otherPaneWidth-300-8));
  const value=Number.isFinite(requested)?requested:minimum;
  return Math.round(Math.min(maximum,room,Math.max(minimum,value)));
}
