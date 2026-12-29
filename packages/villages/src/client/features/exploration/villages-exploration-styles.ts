import { STORYBOOK_DAY, STORYBOOK_NIGHT } from "../../shared/storybook-colors.js";

const P = "marinara-capability-villages";

export const EXPLORATION_STYLES = `
.${P}-home-full[data-theme] {
  ${STORYBOOK_NIGHT}
  --explore-background:var(--background); --explore-surface:var(--popover); --explore-panel:var(--popover);
  --explore-text:var(--foreground); --explore-muted:var(--muted-foreground);
  --explore-border:var(--border); --explore-selected:var(--menu-tab-line);
  --explore-chrome:var(--menu-mobile-rail,var(--popover));
  --explore-map-bar:var(--menu-map-surface,var(--secondary));
  --explore-hover:var(--menu-hover,var(--secondary)); --explore-ink:var(--primary-foreground); --explore-radius:7px;
  background:var(--explore-background); color:var(--explore-text); overflow:hidden;
  font-family:var(--menu-font); padding:0; gap:0;
}
.${P}-home-full[data-theme="day"] {
  ${STORYBOOK_DAY}
  --explore-point-ring:var(--foreground);
}
.${P}-sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; border:0; }
.${P}-home-full .${P}-home-bar { min-height:48px; padding:4px 12px; gap:10px; border-bottom:1px solid var(--explore-border); background:var(--explore-chrome); }
.${P}-home-full .${P}-agenda-launch { color:var(--explore-text); font-size:14px; font-weight:600; background:transparent; cursor:pointer; padding:4px; min-height:44px; border:0; }
.villages-founding-dialog.${P}-agenda-dialog[data-compact=true] { height:fit-content; margin:auto; }
.${P}-day-plans { list-style:none; margin:0; padding:0 10px; }
.${P}-day-plans li { display:flex; gap:1rem; flex-wrap:wrap; padding:14px 0; border-bottom:1px solid color-mix(in srgb,currentColor 16%,transparent); }
.${P}-day-plans li:last-child { border-bottom:0; }
.${P}-day-plans li > span { font-variant-numeric:tabular-nums; font-size:.9em; }
.${P}-day-plans li > div { flex:1 0 8rem; min-width:0; overflow-wrap:anywhere; line-height:1.4; }
.${P}-map-identity { display:flex; align-items:center; gap:12px; min-width:0; max-width:42%; }
.${P}-map-identity>strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:clamp(16px,1.45cqw,22px); }
.${P}-home-full .${P}-mobile-datetime { border:0; background:transparent; color:var(--explore-muted); padding:0; gap:5px; }
.${P}-home-full .${P}-mobile-clock { flex-direction:row; gap:5px; font-size:12px; line-height:1.2; }
.${P}-home-full .${P}-mobile-clock strong { margin-inline-start:.25em; }
.${P}-home-full .${P}-home-bar .${P}-button { border:1px solid var(--explore-border); border-radius:var(--explore-radius); background:var(--explore-surface); color:var(--explore-text); min-height:40px; font:inherit; font-size:13px; }
.${P}-explore-nav { display:flex; flex:0 0 auto; min-height:56px; padding:0; border-top:1px solid var(--explore-border); background:var(--explore-background); }
.${P}-explore-nav button { flex:1; min-width:0; min-height:56px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:3px; border:0; border-top:3px solid transparent; background:transparent; color:var(--explore-muted); font:inherit; font-size:12px; cursor:pointer; }
.${P}-explore-nav svg { width:22px; height:22px; }
.${P}-explore-nav button[aria-pressed="true"] { color:var(--explore-selected); border-top-color:var(--explore-selected); background:transparent; }
.${P}-home-full[data-mobile="false"] .${P}-explore-nav { min-height:44px; padding:0; border:0; background:transparent; }
.${P}-home-full[data-mobile="false"] .${P}-explore-nav button { flex:0 1 auto; flex-direction:row; min-height:44px; gap:7px; padding:0 clamp(9px,1.2cqw,22px); border-top:0; border-bottom:3px solid transparent; font-size:clamp(15px,1.15cqw,18px); color:inherit; }
.${P}-home-full[data-mobile="false"] .${P}-explore-nav button[aria-pressed="true"] { border-bottom-color:var(--explore-selected); font-weight:600; }
.${P}-home-full .${P}-room { display:flex; align-items:stretch; justify-content:flex-start; padding:0; gap:0; margin:0; overflow:hidden; }
.${P}-home-map-paper { position:relative; display:flex; flex:1 1 auto; min-width:0; min-height:0; }
.${P}-home-full .${P}-home-map-viewport { position:relative; flex:1 1 auto; width:auto; min-width:0; height:100%; overflow:hidden; }
.${P}-venue-arrival {
  position:absolute; inset:0; z-index:8; container:venue-arrival/size;
  --background:#302d47; --foreground:#f0dfbc; --border:#a39b8460;
  --secondary:#514157; --menu-field:#74536755; --menu-field-border:#b47f9b; --menu-tab-line:#d29399;
  --menu-font:"village-letter-lora",Georgia,serif;
  color:var(--foreground); background:var(--background); font-family:var(--menu-font);
}
/* Keep the camera and its surrounding layout stationary beneath the full-height arrival. */
.${P}-venue-arrival + .${P}-explore-nav { visibility:hidden; }
/* Map arrivals sit outside the scrolling desk stage. */
.${P}-venue-arrival .${P}-workspace-body { height:100%; }
.${P}-venue-arrival .${P}-workspace-content { flex:1; overflow:auto; overscroll-behavior-y:contain; padding:0; }
@media (prefers-reduced-motion:no-preference) {
  .${P}-venue-arrival { animation:${P}-arrival-fade .2s ease-out both; }
}
@keyframes ${P}-arrival-fade { from { opacity:0; } to { opacity:1; } }
.${P}-map-tools { position:absolute; z-index:7; left:12px; right:12px; top:12px; display:flex; gap:6px; pointer-events:none; }
.${P}-home-map-paper > .${P}-map-scene-return {
  position:absolute; z-index:7; top:12px; left:12px; display:inline-flex; align-items:center; gap:8px;
  min-height:48px; padding:0 16px; border:1px solid var(--explore-ink); border-radius:var(--explore-radius);
  background:var(--primary); color:var(--primary-foreground); box-shadow:0 2px 6px #11172066;
  font:inherit; font-size:15px; font-weight:700; cursor:pointer;
}
.${P}-map-scene-return > span { font-size:20px; line-height:1; }
.${P}-map-tools > * { pointer-events:auto; }
.${P}-map-tools > button,.${P}-map-tools summary { display:flex; align-items:center; gap:8px; min-height:44px; max-width:100%; box-sizing:border-box; padding:8px 10px; border:1px solid var(--explore-border); border-radius:var(--explore-radius); background:var(--explore-surface); color:var(--explore-text); font:inherit; font-size:13px; cursor:pointer; list-style:none; }
.${P}-map-tools > button { min-width:0; padding-block:6px; }
.${P}-map-tools > button > span { display:grid; min-width:0; gap:2px; text-align:left; line-height:1.15; }
.${P}-map-tools > button > span > * { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.${P}-map-tools > button strong { font-weight:600; }
.${P}-map-tools > button small { color:var(--explore-muted); }
.${P}-map-tools svg { width:20px; height:20px; flex:none; }
.${P}-map-tools summary::-webkit-details-marker { display:none; }
.${P}-map-tools .${P}-map-options { position:absolute; left:0; top:calc(100% + 6px); display:grid; gap:4px; width:min(15rem,100%); padding:6px; box-sizing:border-box; border:1px solid var(--explore-border); border-radius:var(--explore-radius); background:var(--explore-panel); box-shadow:0 8px 24px #0006; }
.${P}-map-options label,.${P}-map-options button { display:flex; align-items:center; gap:8px; min-height:44px; padding:8px; border:0; border-radius:4px; background:transparent; color:var(--explore-text); font:inherit; text-align:left; box-sizing:border-box; }
.${P}-map-options input { width:18px; height:18px; }
.${P}-home-full .${P}-mailbox-launch { position:relative; display:grid; place-items:center; width:44px; height:44px; padding:10px; border:0; border-radius:8px; background:transparent; color:var(--explore-muted); cursor:pointer; }
.${P}-mailbox-launch svg { width:22px; height:22px; fill:none; stroke:currentColor; stroke-width:1.7; }
.${P}-mailbox-dot { position:absolute; top:7px; right:6px; width:8px; height:8px; border-radius:50%; background:#e33440; box-shadow:0 0 0 2px var(--explore-background); }
.${P}-stage[data-exploration="true"] { flex:1; display:block; width:100%!important; height:100%!important; aspect-ratio:auto!important; border:0; border-radius:0; touch-action:none; user-select:none; }
.${P}-stage[data-exploration="true"] .${P}-canvas { overflow:clip; cursor:grab; }
.${P}-stage[data-exploration="true"][data-mobile-gesturing="true"] .${P}-canvas { cursor:grabbing; }
.${P}-stage[data-exploration="true"] .${P}-canvas-img { max-width:none; max-height:none; pointer-events:none; }
.${P}-explore-anchor { position:absolute; z-index:2; width:0; height:0; }
.${P}-explore-anchor:has([data-selected="true"]) { z-index:3; }
.${P}-stage[data-exploration="true"] .${P}-explore-marker.${P}-pin {
  position:absolute; left:0; top:0; transform:translate(-50%,-22px); display:flex; flex-direction:column;
  align-items:center; justify-content:flex-start; gap:4px; min-width:44px; min-height:44px; width:auto; height:auto;
  max-width:none; padding:0 6px 4px; border:0; border-radius:0; background:transparent; box-shadow:none;
  color:#f5f6fa; cursor:pointer; overflow:visible; white-space:nowrap;
}
.${P}-map-point { display:block; flex:none; margin-top:17.5px; width:9px; height:9px; border-radius:50%; background:#f5f6fa; box-shadow:0 0 0 3px #151b29b3; }
.${P}-explore-marker[data-crowded]:not(:focus-visible):not(:hover):not([data-selected="true"]) .${P}-map-label { visibility:hidden; width:0; padding:0; }
.${P}-explore-anchor:focus-within,.${P}-explore-anchor:hover { z-index:3; }
.${P}-map-choices{display:grid;gap:6px}.${P}-map-choices button{width:100%;min-height:44px;text-align:start}
.${P}-map-label { display:block; max-width:180px; overflow:hidden; text-overflow:ellipsis; padding:4px 7px; border-radius:4px; background:#101721e8; font-family:inherit; font-weight:600; font-size:12px; line-height:1.3; text-align:center; }
.${P}-explore-marker[data-selected="true"] .${P}-map-point { width:12px; height:12px; margin-top:16px; background:var(--explore-selected); box-shadow:0 0 0 4px var(--explore-surface); }
.${P}-explore-marker[data-selected="true"] .${P}-map-label { border:1px solid var(--explore-selected); }
.${P}-map-camera-controls { display:flex; gap:2px; position:absolute; z-index:6; right:12px; bottom:12px; padding:3px; border:1px solid var(--explore-border); border-radius:7px; background:var(--explore-panel); }
.${P}-map-camera-controls button { min-width:44px; min-height:44px; padding:6px 10px; border:0; border-radius:4px; background:transparent; color:var(--explore-text); font:inherit; cursor:pointer; }
.${P}-map-camera-controls button:first-child,.${P}-map-camera-controls button:last-child { font-size:22px; }
.${P}-stage .${P}-map-zoom-slider {
  --zoom-rail:var(--border); --zoom-accent:var(--menu-tab-line); --zoom-tick:var(--muted-foreground);
  appearance:none; box-sizing:border-box; writing-mode:vertical-lr; direction:rtl;
  right:16px; bottom:16px; z-index:6; width:45px; height:min(158px,calc(100% - 32px));
  margin:0; padding:11px 0; border:1px solid var(--explore-border); border-radius:7px;
  background:
    linear-gradient(var(--zoom-rail),var(--zoom-rail)) center top / 24px 2px,
    linear-gradient(var(--zoom-tick),var(--zoom-tick)) center 25% / 12px 1px,
    linear-gradient(var(--zoom-tick),var(--zoom-tick)) center / 16px 1px,
    linear-gradient(var(--zoom-tick),var(--zoom-tick)) center 75% / 12px 1px,
    linear-gradient(var(--zoom-accent),var(--zoom-accent)) center bottom / 24px 2px,
    linear-gradient(to top,var(--zoom-accent) var(--map-zoom-position),var(--zoom-rail) var(--map-zoom-position)) center / 2px 100%;
  background-color:var(--explore-panel); background-repeat:no-repeat; background-origin:content-box;
  box-shadow:0 2px 6px #080d1766; cursor:ns-resize;
}
.${P}-map-zoom-slider:focus-visible { outline:2px solid var(--zoom-accent); outline-offset:2px; }
.${P}-map-zoom-slider:disabled { opacity:.5; cursor:default; }
.${P}-map-zoom-slider::-webkit-slider-runnable-track { width:2px; }
.${P}-stage .${P}-map-zoom-slider::-webkit-slider-thumb {
  appearance:none; box-sizing:border-box; width:25px; height:8px; margin-left:-11.5px; opacity:1;
  border:1px solid #e8ddff; border-radius:1px; background:var(--zoom-accent);
}
.${P}-map-zoom-slider::-moz-range-track { width:2px; background:transparent; }
.${P}-stage .${P}-map-zoom-slider::-moz-range-thumb {
  box-sizing:border-box; width:25px; height:8px; opacity:1;
  border:1px solid #e8ddff; border-radius:1px; background:var(--zoom-accent);
}
@media (hover:none) and (pointer:coarse) {
  .${P}-stage .${P}-map-zoom-slider { display:none; }
}
.${P}-home-full button:disabled { opacity:.5; cursor:default; }
.${P}-home-full :is(button,input,[tabindex]):focus-visible { outline:3px solid var(--explore-selected); outline-offset:-3px; }
.${P}-home-full .${P}-map-scene-return:focus-visible { outline-color:var(--explore-ink); outline-offset:-4px; }
.${P}-home-full button:hover:not(:disabled) { filter:brightness(1.12); }

/* Engine accent animations must not recolor map-control icons. */
.${P}-home-full :is(.${P}-home-bar,.${P}-explore-nav,.${P}-map-tools) svg { color:inherit; }
.${P}-home-full[data-mobile="true"] .${P}-home-bar {
  min-height:44px; padding:0 4px 0 14px; gap:2px; background:var(--explore-chrome);
}
.${P}-home-full[data-mobile="true"] .${P}-map-identity {
  flex:1; gap:8px; max-width:none; justify-content:space-between;
}
.${P}-home-full[data-mobile="true"] .${P}-map-identity>strong { min-width:0; font-size:17px; }
.${P}-home-full .${P}-mailbox-launch { color:var(--explore-text); }
.${P}-map-weather { position:relative; flex:none; }
.${P}-map-weather summary {
  display:flex; align-items:center; gap:5px; min-height:44px; padding:0 6px;
  font-size:14px; font-variant-numeric:tabular-nums; cursor:pointer; list-style:none;
}
.${P}-map-weather summary::-webkit-details-marker { display:none; }
.${P}-map-weather>div {
  position:absolute; inset:100% 0 auto auto; display:grid; gap:3px; width:max-content;
  max-width:min(15rem,calc(100vw - 64px)); padding:10px 12px; box-sizing:border-box;
  background:var(--explore-panel); border:1px solid var(--explore-border); border-radius:5px;
  box-shadow:0 3px 12px #0003; font-size:14px; overflow-wrap:anywhere;
}
.${P}-home-full[data-mobile="true"] .${P}-home-map-paper { flex-direction:column; }
.${P}-home-full[data-mobile="true"] .${P}-map-weather summary:focus-visible {
  outline:2px solid var(--explore-selected); outline-offset:-2px;
}
.${P}-home-full[data-mobile="true"] .${P}-home-map-paper>.${P}-map-scene-return {
  position:relative; inset:auto; flex:none; justify-content:flex-start; min-height:44px; border:0;
  border-bottom:1px solid var(--explore-border); border-radius:0; color:var(--explore-text);
  background:var(--explore-map-bar); box-shadow:none;
}
.${P}-home-full .${P}-map-label {
  color:var(--explore-text); background:var(--explore-panel); border:1px solid var(--explore-border);
}
.${P}-home-full .${P}-map-point { box-shadow:0 0 0 2px var(--explore-point-ring,var(--explore-panel)); }
.${P}-explore-nav[data-compact] {
  min-height:var(--menu-bottom-nav-height); background:var(--menu-bottom-nav-surface,var(--popover)); border-top:1px solid var(--border);
}
.${P}-explore-nav[data-compact] button {
  position:relative; justify-content:flex-start; gap:2px; padding:5px 0 11px;
  border:0; border-radius:0; color:var(--foreground); font-size:14px; line-height:1.2;
}
.${P}-explore-nav[data-compact] button>svg { flex:none; }
.${P}-explore-nav .${P}-catchup-dot { position:absolute; top:1px; left:calc(50% + 8px); display:grid; place-items:center; width:18px; height:18px; border:1px solid #f7e2b9; border-radius:50%; background:#8a4d61; color:#fff1d7; font:700 11px/1 system-ui,sans-serif; pointer-events:none; }
.${P}-explore-nav[data-compact] button[aria-pressed="true"] {
  background:transparent;
}
.${P}-explore-nav[data-compact] button[aria-pressed="true"]::after {
  content:""; position:absolute; inset-inline:1px; bottom:3px; height:3px;
  background:var(--menu-selected-ink,var(--menu-tab-line));
}
.${P}-home-full[data-mobile="true"] .${P}-room { margin:0; padding:0 0 var(--villages-exploration-inset,0px); box-sizing:border-box; flex-direction:column; }
.${P}-home-full[data-mobile="true"] .${P}-home-map-viewport { width:100%; height:auto; min-height:0; flex:1 1 0; }
.${P}-home-full[data-mobile="true"] .${P}-map-label {
  box-sizing:border-box; max-width:140px;
  transform:translateX(clamp(calc(6px - var(--pin-left) + 50%),0px,calc(var(--pin-right) - 6px - 50%)));
}
.${P}-home-full[data-mobile="true"] .${P}-explore-nav { position:relative; z-index:9; transform:translateY(calc(-1 * var(--villages-exploration-inset,0px))); }

@container (min-width:705px) and (max-width:1000px) {
  .${P}-home-full .${P}-map-identity { flex-direction:column; align-items:flex-start; gap:2px; }
  .${P}-home-full[data-mobile="false"] .${P}-explore-nav button { padding:0 7px; font-size:12px; }
}
.${P}-maps-toolbar { display:flex; flex:none; align-items:center; gap:8px; padding:4px 12px; border-bottom:1px solid var(--explore-border); background:var(--explore-panel); }
.${P}-maps-toolbar label { display:flex; align-items:center; gap:4px; min-height:44px; white-space:nowrap; }
.${P}-maps-toolbar input[type=checkbox] { width:1.1rem; height:1.1rem; min-height:0; margin:0; }
.${P}-maps-toolbar button,.${P}-maps-overview button { min-height:44px; border:1px solid var(--explore-border); border-radius:7px; padding:8px 12px; background:var(--explore-surface); color:var(--explore-text); font:inherit; cursor:pointer; }
.${P}-maps-overview { flex:1; min-width:0; overflow:auto; padding:16px; }
.${P}-maps-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.${P}-maps-heading h2 { margin:0 0 12px; font-size:20px; }
.${P}-maps-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(240px,100%),1fr)); gap:16px; margin-top:12px; }
.${P}-maps-grid button { display:flex; flex-direction:column; align-items:stretch; text-align:left; padding:0; overflow:hidden; }
.${P}-maps-grid img { width:100%; aspect-ratio:16/9; object-fit:cover; }
.${P}-maps-grid strong { padding:12px 12px 4px; }
.${P}-maps-grid small { padding:0 12px 12px; color:var(--explore-muted); }
.${P}-maps-empty { position:absolute; z-index:2; top:16px; left:16px; max-width:calc(100% - 32px); padding:10px 14px; border-radius:7px; background:var(--explore-panel); color:var(--explore-text); }
.${P}-maps-settings { margin:16px 0; }
.${P}-maps-saved-row { display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:center; gap:12px; border:1px solid var(--border); border-radius:8px; padding:10px; margin:10px 0; }
.${P}-maps-saved-row img { width:100px; height:64px; object-fit:cover; border-radius:4px; }
.${P}-maps-saved-row span { min-width:0; overflow-wrap:anywhere; }
.${P}-maps-saved-row small { display:block; color:var(--muted-foreground); margin-top:4px; }
.${P}-maps-editor { padding:14px; border:1px solid var(--border); border-radius:8px; }
.${P}-maps-editor>label { display:block; margin:12px 0; }
.${P}-maps-editor :is(input:not([type=file]),textarea,select) { display:block; box-sizing:border-box; width:100%; min-height:44px; margin-top:5px; padding:9px; border:1px solid var(--border); border-radius:6px; background:var(--background); color:var(--foreground); font:inherit; }
.${P}-maps-editor input[type=file] { display:block; max-width:100%; }
.${P}-maps-editor .${P}-stage { width:100%!important; max-height:55vh; }
@container (max-width:500px) {
  .${P}-maps-toolbar { padding:4px 8px; gap:4px; overflow-x:auto; }
  .${P}-maps-toolbar>* { flex-shrink:0; white-space:nowrap; }
  .${P}-maps-saved-row img { width:72px; height:52px; }
}

`;
