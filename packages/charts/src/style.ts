/**
 * The look of everything around the drawing. It names no class of the app and loads nothing,
 * so that a chart looks the same in an isolated report. Colours are the variables that
 * `html.ts` writes from the palette. The font is that of the page around it.
 */
export const CHART_CSS = `
.kc{display:block;margin:0;min-width:0;position:relative;color:var(--kc-strong);font-variant-numeric:tabular-nums;font-size:13px;line-height:1.45;text-align:left}
.kc *{box-sizing:border-box}
.kc-screen{background:var(--kc-surface);border:1px solid var(--kc-line);border-radius:12px;padding:12px 14px}
.kc-head{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:flex-start;justify-content:space-between}
.kc-words{flex:1 1 220px;min-width:0}
.kc-title{display:block;font-size:15px;font-weight:600;line-height:1.35;overflow-wrap:anywhere}
.kc-note,.kc-foot{display:block;color:var(--kc-text);overflow-wrap:anywhere}
.kc-foot{margin:6px 0 0;font-size:12px}
.kc-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.kc-chip{border:1px solid var(--kc-axis);border-radius:5px;padding:0 6px;font-size:12px;color:var(--kc-strong)}
.kc-tools{display:flex;gap:2px;margin:-4px -6px 0 0}
.kc-tools button,.kc-legend button,.kc-more{font:inherit;color:inherit;background:none;border:0;border-radius:7px;cursor:pointer}
.kc-tools button{min-width:34px;height:34px;padding:0 7px;display:grid;place-items:center;font-size:12px;color:var(--kc-text)}
.kc-tools svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.kc-tools button:disabled{opacity:.4;cursor:default}
.kc button:focus-visible,.kc-plot:focus-visible,.kc summary:focus-visible,.kc-scroll:focus-visible{outline:2px solid var(--kc-ring);outline-offset:1px}
@media(hover:hover){.kc-tools button:hover:enabled,.kc-legend button:hover{background:var(--kc-line)}}
.kc-legend{display:flex;flex-wrap:wrap;gap:0 4px;margin:4px 0 2px -6px;padding:0;list-style:none}
.kc-legend button,.kc-legend span.kc-item{display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:2px 6px;font-size:13px;text-align:left}
.kc-legend svg{flex:none}
.kc-legend button[aria-pressed=false]{text-decoration:line-through;color:var(--kc-text)}
.kc-legend button[aria-pressed=false] svg{opacity:.35}
.kc-plot{position:relative;margin-top:6px;border-radius:6px;touch-action:pan-y;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;cursor:crosshair;outline-offset:3px}
.kc-plot[data-zoomed]{cursor:grab}
.kc-plot[data-still]{cursor:default}
.kc-plot>.kc-svg{display:block;max-width:none}
.kc-plot[data-still]>.kc-svg{width:100%;height:auto}
.kc-over{position:absolute;inset:0;pointer-events:none;overflow:visible}
.kc-empty{display:grid;place-items:center;min-height:150px;border:1px dashed var(--kc-axis);border-radius:8px;color:var(--kc-text);text-align:center;padding:16px;margin-top:8px}
.kc-tip{position:absolute;top:0;left:0;z-index:2;pointer-events:none;max-width:min(290px,80%);background:var(--kc-surface);border:1px solid var(--kc-axis);border-radius:8px;padding:6px 9px;font-size:12px;line-height:1.4;box-shadow:0 4px 14px rgb(0 0 0/.16)}
.kc-tip b{display:block;font-weight:600;overflow-wrap:anywhere}
.kc-tip table{border-collapse:collapse}
.kc-tip td{padding:1px 0;vertical-align:top;color:var(--kc-text)}
.kc-tip td:first-child{padding-right:6px;white-space:nowrap}
.kc-tip td:nth-child(2){padding-right:12px;overflow-wrap:anywhere}
.kc-tip td:last-child{text-align:right;color:var(--kc-strong);font-weight:600}
.kc-tip small{display:block;font-size:11px;font-weight:400;color:var(--kc-text)}
.kc-table{margin-top:4px;font-size:12px}
.kc-table summary{cursor:pointer;color:var(--kc-text);padding:6px 0;width:fit-content;border-radius:4px}
.kc-scroll{max-height:300px;overflow:auto;border-radius:6px}
.kc-table table{border-collapse:collapse;width:100%}
.kc-table caption{text-align:left;color:var(--kc-text);padding:4px 0}
.kc-table th,.kc-table td{padding:4px 12px 4px 0;text-align:right;white-space:nowrap;border-bottom:1px solid var(--kc-line)}
.kc-table th:first-child,.kc-table td:first-child{text-align:left}
.kc-table th{font-weight:600}
.kc-said{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.kc-full{width:100vw;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:var(--kc-surface)}
.kc-full .kc-screen,.kc-screen:fullscreen{border:0;border-radius:0;width:100%;height:100%;overflow:auto;padding:max(14px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(14px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
.kc-paper{display:none;font-size:11px;break-inside:avoid;color:#000}
.kc-paper .kc-title{font-size:13px}
.kc-paper .kc-foot{font-size:10px}
.kc-paper>.kc-svg{display:block;width:100%;height:auto;margin-top:4px}
.kc-paper .kc-legend{gap:0 12px;margin:2px 0}
.kc-paper .kc-legend span.kc-item{min-height:0;padding:1px 0;font-size:11px}
.kc[data-mode=print] .kc-paper{display:block}
@media print{.kc[data-mode=screen] .kc-screen:has(~.kc-paper>.kc-svg),.kc[data-mode=screen] .kc-screen:has(~.kc-paper>.kc-empty){display:none}.kc .kc-paper{display:block}.kc-tools,.kc-tip,.kc-over,.kc-table{display:none}}
@media(forced-colors:active){.kc-svg{forced-color-adjust:none}}
`.trim()
