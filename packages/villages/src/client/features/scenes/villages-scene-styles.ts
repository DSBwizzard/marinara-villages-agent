import { STORYBOOK_DAY_PALETTE, STORYBOOK_NIGHT_PALETTE } from "../../shared/desk-styles.js";
import { STORYBOOK_VILLAGER_CARD } from "../../shared/storybook-colors.js";
const tag = "marinara-capability-villages";

/** Package-owned presentation; Engine source and ordinary Home tabs stay intact. */
export const VILLAGES_SCENE_STYLES = `
[data-component="HomeBrowserHub"]:has(${tag}) .mari-home-browser-chrome { display:none!important; }
[data-component="HomeBrowserHub"]:has(${tag}[data-scene-play]) [data-component="HomeBrowserHub.Content"] { overflow: hidden; }
${tag}[data-scene-play] { height: var(--villages-scene-canvas-height, 100%) !important; }
.${tag}-root.${tag}-room-screen { position: relative; }
.${tag}-room-time, .${tag}-room-zone { display: block; overflow: hidden; text-overflow: ellipsis; font-size: .6875rem; opacity: .8; }
.${tag}-room-screen > .${tag}-room-error { position: absolute; z-index: 20; top: 3rem; left: .75rem; right: .75rem; max-height: max(3rem, calc(var(--villages-scene-visible-height, 100cqh) - 9rem)); overflow-y: auto; }
.${tag}-room-screen > .${tag}-chat { position: relative; flex: 1 0 100%; height: 100%; min-height: 0; }
.${tag}-room-screen > .${tag}-chat { overflow:clip; }
.${tag}-room-screen .${tag}-chat-stage {
  position: absolute; inset: 0; width: 100%; height: 100%; padding: 3rem .75rem 0;
  flex: none; transform: translateY(var(--villages-scene-stage-offset, 0px));
}
/* Crowded slots set the centers, while full-body art can extend beyond them. */
.${tag}-room-screen:not([data-mobile="true"]) .${tag}-chat-cast-person > img:not([data-framing="half"]) { min-width: 25cqw; }
.${tag}-room-screen .${tag}-chat-scene { transform: translateY(var(--villages-scene-stage-offset, 0px)); }
.${tag}-room-screen .${tag}-chat-vn {
  position: absolute; z-index: 10; left: 50%; bottom: var(--villages-scene-dock-bottom, 0px);
  transform: translateX(-50%); width: min(58rem, calc(100% - 1.25rem)); margin: 0;
  padding: .5rem; gap: .375rem;
  border: 1px solid var(--border); border-radius: 1rem; background: var(--secondary); box-shadow: 0 .25rem .75rem #0003;
}
${tag}[data-scene-keyboard] .${tag}-chat-vn { padding-bottom: 0; }
.${tag}-room-screen .${tag}-chat-vn[hidden] { display: none; }
.${tag}-room-screen .${tag}-chat-vn[data-history-open=true] { height:min(60cqh, max(0px, calc(var(--villages-scene-visible-height,100cqh) - 5rem))); background:var(--popover); box-shadow:none; }
.${tag}-room-screen .${tag}-chat-vn[data-history-open=true] > :is(.${tag}-chat-vn-card,.${tag}-scene-dock-tools) { display:none; }
.${tag}-room-screen .${tag}-chat-vn[data-history-open=true] > .${tag}-composer { padding-top:.5rem; border-top:1px solid var(--border); }
.${tag}-room-screen img[data-npc-sprite] { object-fit:contain; opacity:.78; filter:none; background:transparent; border:0; border-radius:0; box-shadow:none; }
.${tag}-room-screen .${tag}-chat-log {
  position:static; inset:auto; width:auto; flex:1; min-height:0; max-height:none; overflow:hidden; background:transparent; border:0; border-radius:0; padding:0; box-shadow:none;
}
.${tag}-scene-history { display:flex; flex-direction:column; flex:1; min-height:0; min-width:0; }
.${tag}-scene-history-pages { display:flex; flex:none; align-items:center; gap:.25rem; padding-bottom:.25rem; border-bottom:1px solid var(--border); }
.${tag}-scene-history-pages .${tag}-chat-vn-button { justify-content:center; min-height:32px; min-width:32px; padding:0; color:var(--foreground); }
.${tag}-scene-history-pages .${tag}-scene-history-close { margin-left:auto; }
.${tag}-scene-history-pages svg { width:18px; height:18px; }
.${tag}-scene-history-body { flex:1; min-height:0; overflow-y:auto; overflow-x:hidden; overscroll-behavior:contain; padding-top:.375rem; }
.${tag}-scene-history-entry { margin-bottom:1rem; }
.${tag}-scene-history-entry .${tag}-chat-vn-portrait { width:28px; height:28px; border-radius:.4rem; flex:none; }
.${tag}-room-screen[data-mobile="true"] .${tag}-scene-history-pages .${tag}-chat-vn-button { min-height: 44px; min-width: 44px; }
.${tag}-room-screen .${tag}-composer { border: 0; padding: 0; gap: .375rem; }
.${tag}-scene-opening-actions { display: flex; flex-wrap: wrap; gap: .375rem; padding: .375rem .75rem; }
.${tag}-scene-opening-actions button { min-height: 44px; }
.${tag}-room-screen .${tag}-chat-input { padding: .375rem .5rem; gap: .25rem; }
.${tag}-room-screen .${tag}-chat-input > label { min-width: 2rem; font-size: .8rem; font-weight: 600; }
.${tag}-room-screen .${tag}-scene-composer-box { display: grid; gap: 0; }
.${tag}-scene-editor { min-width: 0; min-height: 2.8em; max-height: 2.8em; overflow: auto; overflow-wrap: anywhere; white-space: pre-wrap; line-height: 1.4; padding: .15rem 0; }
.${tag}-scene-editor:focus { outline: none; }
.${tag}-scene-editor:not([data-has-draft]):not(:focus)::after { content: attr(data-placeholder); color: var(--muted-foreground); pointer-events: none; }
.${tag}-scene-editor:not([data-has-draft]):not(:focus) [data-scene-mode] { display: none; }
.${tag}-scene-editor:not([data-has-draft]) [data-scene-mode]::before { display: none; }
.${tag}-scene-editor:not([data-has-draft])::before,
.${tag}-scene-editor [data-scene-mode]::before { display: inline-block; margin: 0 .35em 0 .4em; padding: 0 .35em; border-radius: .35rem; font: 600 .75em/1.5 system-ui, sans-serif; background: var(--secondary); color: var(--foreground); vertical-align: .05em; user-select: none; }
.${tag}-scene-editor:not([data-has-draft])::before { content: attr(data-typing-mode); margin-inline-start: 0; pointer-events: none; }
.${tag}-scene-editor[data-typing-mode="Do"]:not([data-has-draft])::before { background: light-dark(#eee3ca, #54462f); }
.${tag}-scene-editor [data-scene-mode]:first-child::before { margin-inline-start: 0; }
.${tag}-scene-editor [data-scene-mode="say"]::before { content: "Say"; }
.${tag}-scene-editor [data-scene-mode="do"]::before { content: "Do"; background: light-dark(#eee3ca, #54462f); }
.${tag}-scene-editor::highlight(villages-private-draft) { color: var(--muted-foreground); }
.${tag}-scene-composer-tools { display:flex; align-items:center; gap:.375rem; }
.${tag}-scene-composer-tools > .${tag}-chat-send { margin-inline-start:auto; }
.${tag}-room-screen .${tag}-scene-composer-box:has(> .${tag}-scene-editor[aria-disabled="true"]) { display:flex; }
.${tag}-scene-editor[aria-disabled="true"] { flex:1; min-height:1.4em; max-height:1.4em; }
.${tag}-scene-editor[aria-disabled="true"] + .${tag}-scene-composer-tools > .${tag}-scene-mode-switch { display:none; }
.${tag}-scene-mode-switch { display:flex; border:1px solid var(--border); border-radius:.5rem; overflow:hidden; }
.${tag}-scene-mode-switch > button { min-width:2.5rem; min-height:1.5rem; border:0; background:transparent; color:inherit; padding:0 .4rem; font:inherit; font-size:.8rem; cursor:pointer; }
.${tag}-scene-mode-switch > button[aria-pressed="true"] { background:var(--secondary); font-weight:600; }
.${tag}-room-screen[data-mobile="true"] .${tag}-scene-mode-switch > button { min-width:44px; min-height:38px; }
.${tag}-room-screen[data-mobile="true"] .${tag}-scene-editor { font-size:1rem; }
.${tag}-scene-request { display:flex;align-items:center;justify-content:space-between;gap:.45rem;margin:0 0 .35rem;padding:.35rem .6rem;font-size:.86rem;overflow-wrap:anywhere;white-space:normal;max-height:6rem;overflow:auto; }
.${tag}-scene-request button {flex:none;min-width:2.3rem; min-height:2.3rem;}
div.${tag}-scene-spoken-preview { display:flex; align-items:center; flex-wrap:wrap; gap:.4rem; white-space:normal; overflow:visible; }
div.${tag}-scene-spoken-preview button { min-height:36px; padding:4px 8px; cursor:pointer; color:inherit; background:transparent; border:1px solid currentColor; border-radius:6px; }
.${tag}-scene-spoken-preview { margin: 0 0 .25rem; font-size: .75rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.${tag}-room-screen .${tag}-chat-input > .${tag}-textarea {
  height: auto; min-height: 0; max-height: 12.5rem; padding: 0; font-size: .875rem; line-height: 1.5;
}
.${tag}-room-screen .${tag}-chat-input > .${tag}-textarea:focus,
.${tag}-room-screen .${tag}-chat-input > .${tag}-textarea:focus-visible { outline: none; box-shadow: none; border: 0; }
.${tag}-room-screen .${tag}-chat-send {
  width: 2rem; height: 2rem; min-width: 0; min-height: 0; padding: 0; border: 0; border-radius: .75rem;
  background: transparent; color: var(--foreground); font-weight: normal; touch-action: manipulation;
}
.${tag}-room-screen .${tag}-chat-send svg { width: .9375rem; height: .9375rem; }
.${tag}-room-screen .${tag}-chat-send:hover:not(:disabled) { background: color-mix(in srgb, var(--foreground) 10%, transparent); color: var(--foreground); }
.${tag}-room-screen .${tag}-room-actions-menu { max-height: max(3rem, calc(var(--villages-scene-visible-height, 100cqh) - 4rem)); overflow-y: auto; }
.villages-founding-dialog.villages-scene-move {
  ${STORYBOOK_NIGHT_PALETTE}; color-scheme:dark; --move-card:#514157; --move-line:#a5ac8b; --move-caution:#d9b37c;
  width:min(58rem,calc(100vw - 2rem)); height:fit-content; padding:1.25rem;
  max-height:calc(100dvh - 2rem); overflow:auto; border:1px solid var(--border); border-radius:1rem;
  background:linear-gradient(145deg,color-mix(in srgb,var(--secondary) 42%,transparent),transparent 65%),var(--background); color:var(--foreground); font:16px/1.4 var(--menu-font); box-shadow:0 1.5rem 5rem #0005;
}
.villages-founding-dialog.villages-scene-move-day { ${STORYBOOK_DAY_PALETTE}; color-scheme:light; --move-card:#dae7d2; --move-line:#789483; --move-caution:#8b6035; }
.villages-scene-move::backdrop { background:#11131c70; backdrop-filter:blur(4px); }
.villages-founding-dialog.villages-scene-move > header { display:flex; align-items:center; gap:.75rem; margin:0; padding:0; background:transparent; }
.villages-founding-dialog.villages-scene-move > header h3 { flex:1; min-width:0; margin:0; font:600 2rem/1.1 var(--menu-font); }
.villages-founding-dialog.villages-scene-move button { min-height:44px; border:1px solid var(--border); border-radius:.6rem; background:var(--secondary); color:inherit; font:inherit; padding:.45rem .8rem; }
.villages-founding-dialog.villages-scene-move > header button { flex:none; width:auto; margin:0; background:transparent; }
.villages-founding-dialog.villages-scene-move > header > button:last-child { width:44px; padding:0; font-size:1.5rem; }
.villages-founding-dialog.villages-scene-move button:focus-visible { outline:2px solid var(--menu-tab-line); outline-offset:3px; }
.villages-scene-move .villages-founding-editor-body { display:grid; gap:.75rem; padding:0; }
.villages-scene-move-tabs { display:grid; grid-template-columns:1fr 1fr; margin:0 0 .75rem; border-bottom:1px solid var(--border); }
.villages-founding-dialog.villages-scene-move .villages-scene-move-tabs button { margin:0 10%; padding-inline:0; border:0; border-bottom:3px solid transparent; border-radius:0; background:transparent; }
.villages-founding-dialog.villages-scene-move .villages-scene-move-tabs button[aria-pressed="true"] { border-bottom-color:var(--menu-tab-line); font-weight:700; }
.villages-scene-move-venues { display:grid; gap:.65rem; width:min(100%,32rem); margin-inline:auto; }
.villages-scene-move-venues h4 { margin:0; font-size:1.55rem; overflow-wrap:anywhere; }
.villages-scene-move-venues .villages-scene-move-map-name { font-size:1.25rem; font-weight:500; }
.villages-scene-move-cards { --art-height:clamp(3rem,min(23vw,15dvh),8rem); display:grid; grid-template:repeat(2,calc(var(--art-height) + 3.3rem))/repeat(2,minmax(0,1fr)); gap:.55rem; padding:0; margin:0; list-style:none; }
.villages-founding-dialog.villages-scene-move .villages-scene-move-cards button { display:flex; flex-direction:column; width:100%; height:100%; overflow:hidden; padding:0; background:${STORYBOOK_VILLAGER_CARD}; border-color:var(--menu-card-line,var(--border)); }
.villages-scene-move-cards button > span { display:grid; position:relative; place-items:center; width:100%; height:var(--art-height); flex:none; }
.villages-scene-move-cards svg { width:1.8rem; height:1.8rem; }
.villages-scene-move-cards img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
.villages-scene-move-cards strong { display:grid; place-content:center; flex:1; width:100%; padding:.25rem; overflow-wrap:anywhere; line-height:1.15; }
.villages-scene-move-pages { display:flex; gap:.75rem; justify-content:center; }
.villages-founding-dialog.villages-scene-move .villages-scene-move-pages button { width:44px; padding:0; font-size:1.25rem; }
.villages-founding-dialog.villages-scene-move button:disabled { opacity:.55; }
.villages-founding-dialog.villages-scene-move .villages-scene-move-all { justify-self:start; padding-inline:0; border:0; background:transparent; color:var(--muted-foreground); }
.villages-scene-move-entrance { display:block; width:100%; aspect-ratio:2.1; object-fit:cover; border:1px solid var(--border); border-radius:.65rem; }
.villages-scene-move-venues fieldset { margin:0; border:1px solid var(--border); border-radius:.55rem; }
.villages-scene-move-venues fieldset label { display:flex; flex-direction:row; align-items:center; min-height:44px; gap:.5rem; }
.villages-scene-move-venues fieldset input[type=checkbox] { width:1.2rem; height:1.2rem; min-height:0; flex:none; margin:0; accent-color:var(--primary); }
.villages-scene-move .villages-founding-editor-body p { margin:0; }
.villages-scene-move-location { font-size:.875rem; color:var(--muted-foreground); }
.villages-scene-move .villages-zone-map { margin:0; }
.villages-scene-move .villages-zone-map-canvas { height:clamp(420px,52dvh,540px); min-height:420px; border:0; border-radius:0; background:transparent; }
.villages-scene-move .villages-zone-map-canvas polyline { stroke:var(--move-line); stroke-width:1.5; }
.villages-scene-move .villages-zone-map-canvas button.villages-zone-map-tile {
  --tile-surface:var(--move-card); width:32%; min-height:44px; text-align:left; align-items:flex-start; justify-content:safe center;
  padding:.5rem .75rem; isolation:isolate; border-color:var(--move-line); background:var(--tile-surface);
}
.villages-scene-move .villages-zone-map-tile:has([data-zone-access="trespass"]) { border-color:var(--move-caution); }
.villages-scene-move .villages-zone-map-tile:has([data-zone-access="blocked"]) { border-style:dashed; }
.villages-scene-move .villages-zone-map-canvas button[aria-pressed="true"] { --tile-surface:var(--menu-selected); border-color:var(--menu-tab-line); box-shadow:inset 0 0 0 1px var(--menu-tab-line); }
.villages-scene-move .villages-zone-map-tile[aria-current="location"] small::before { content:""; display:inline-block; width:.4rem; height:.4rem; margin-right:.35rem; border-radius:50%; background:currentColor; vertical-align:middle; }
.villages-scene-move .villages-zone-map-tile strong { position:relative; flex:none; white-space:normal; overflow-wrap:anywhere; font-size:clamp(12px,1rem,18px); line-height:1.15; }
.villages-scene-move .villages-zone-map-label { position:relative; max-width:100%; }
.villages-scene-move .villages-zone-map-tile small { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; white-space:normal; overflow-wrap:anywhere; font-size:clamp(10px,.8rem,14px); line-height:1.1; color:var(--foreground); }
.villages-scene-move .villages-zone-map-art { position:absolute; z-index:-2; inset:0; width:100%; height:100%; object-fit:cover; opacity:.65; pointer-events:none; }
.villages-scene-move .villages-zone-map-tile:has(.villages-zone-map-art)::before { content:""; position:absolute; z-index:-1; inset:0; background:linear-gradient(90deg,var(--tile-surface) 12%,color-mix(in srgb,var(--tile-surface) 94%,transparent) 48%,color-mix(in srgb,var(--tile-surface) 25%,transparent)); pointer-events:none; }
.villages-scene-move-zone { padding-top:1rem; border-top:1px solid var(--border); }
.villages-scene-move .villages-scene-move-companions p { margin:0 0 .5rem; font-size:.85rem; color:var(--muted-foreground); }
.villages-scene-move-confirm { display:flex; align-items:center; flex-wrap:wrap; gap:.5rem; }
.villages-scene-move-confirm p { flex:1; min-width:8rem; }
.villages-scene-move-confirm small { display:block; font-size:.8rem; color:var(--muted-foreground); }
.villages-scene-move-confirm button { flex:none; min-width:5rem; }
.villages-founding-dialog.villages-scene-move .villages-scene-move-primary { background:var(--primary); border-color:var(--move-line); color:var(--primary-foreground); }
@media(max-width:540px) {
 .villages-founding-dialog.villages-scene-move { padding:.85rem; width:calc(100vw - 1rem); margin:.85rem auto auto; }
 .villages-scene-move .villages-zone-map-canvas { min-height:0; height:min(420px,max(220px,calc(100dvh - 10rem))); }
 .villages-scene-move .villages-zone-map-canvas button.villages-zone-map-tile { padding:.3rem; }
 .villages-scene-move-confirm p { flex-basis:100%; }
 .villages-scene-move-confirm button { flex:1; }
}
.${tag}-room-screen .${tag}-chat-head { flex-wrap: nowrap; }
.${tag}-room-screen .${tag}-chat-head:has(:is(.${tag}-room-actions-menu, .${tag}-scene-error-panel, .${tag}-room-stars, .villages-lore-popout)) { z-index: 25; }
.${tag}-room-screen .${tag}-chat-actions { flex: 0 0 auto; }

.${tag}-scene-notice-chips { display: flex; align-items: center; flex: 0 0 auto; gap: .375rem; }
.${tag}-scene-notice-chips:empty { display: none; }
.villages-scene-appointment-chip, .villages-scene-appointment-status {
  display:inline-flex; align-items:center; min-height:44px; gap:9px; box-sizing:border-box; padding:8px 14px;
  border:1px solid #7e947c; border-radius:10px; color:#264b3a; background:#fffaec;
  font: 600 15px/1.3 var(--menu-font); box-shadow:0 2px 9px #12241630;overflow-wrap:anywhere;
}
.villages-scene-appointment-chip {cursor:pointer;}
.villages-scene-appointment-status {background:#e8efdf}
.villages-scene-appointment-chip svg, .villages-scene-appointment-status svg{width:19px;height:19px;flex:none}
.villages-founding-dialog.villages-scene-appointment {
  position:fixed; inset:0; margin:auto; width:min(27rem,calc(100% - 1.5rem)); height:fit-content; min-height:0;
  max-height:calc(100dvh - 1.5rem); box-sizing:border-box; overflow:auto; padding:1rem; border:1px solid var(--border);
  border-radius:1rem; background:var(--popover); color:var(--foreground); font:1rem/1.4 var(--menu-font);
  box-shadow:0 .75rem 2rem #0006;
}
.villages-scene-appointment::backdrop { background:#11131c70; }
.villages-scene-planning fieldset { display:grid; gap:.45rem; margin:.5rem 0; min-width:0; padding:.5rem; border:1px solid var(--border); border-radius:.55rem; }
.villages-scene-planning fieldset p { margin:0; }
.villages-scene-planning fieldset button { min-height:44px; padding:.4rem; border-radius:.45rem; cursor:pointer; background:var(--primary); color:var(--primary-foreground); white-space:normal; overflow-wrap:anywhere; }
.villages-scene-planning textarea { color:var(--foreground); background:var(--popover); border:1px solid var(--foreground); border-radius:.45rem; padding:.4rem .6rem; min-height:4.5rem; font:inherit; }
.villages-founding-dialog.villages-scene-appointment > header { margin:0 0 .75rem; padding:0; background:transparent; }
.villages-scene-appointment > header h3 { font-size:1.35rem; }
.villages-scene-appointment > header button { width:44px; min-height:44px; margin-left:auto; }
.villages-scene-appointment section { display:grid; gap:.4rem; overflow-wrap:anywhere; }
.villages-scene-appointment section + section { margin-top:1rem; padding-top:1rem; border-top:1px solid var(--border); }
.villages-scene-appointment section > p { display:flex; flex-wrap:wrap; column-gap:.65rem; margin:0; }
.villages-scene-appointment section > button {
  min-height:44px; margin-top:.5rem; border:1px solid var(--border); border-radius:.55rem;
  background:var(--primary); color:var(--primary-foreground); font:inherit; cursor:pointer;
}
.villages-scene-appointment section > button:disabled { opacity:.6; cursor:default; }
@media(max-width:540px) {
  .villages-founding-dialog.villages-scene-appointment {
    inset:auto 0 max(.75rem,env(safe-area-inset-bottom)); margin:0 auto;
  }
}
.${tag}-room-screen .${tag}-scene-notice-chips .${tag}-room-notices { position: static; }
.${tag}-room-screen .${tag}-scene-notice-chips :is(.${tag}-room-stars, .${tag}-scene-error-panel) { top: calc(100% + .5rem); left: 0; max-width: 100%; }
.${tag}-room-screen .${tag}-scene-travel-card {
  position: absolute; z-index: 19; top: clamp(4.25rem, 28%, calc(100% - 4.75rem)); left: 50%; transform: translateX(-50%);
  width: min(19rem, calc(100% - 2rem)); box-sizing: border-box; align-items: center; gap: .65rem; padding: .5rem .65rem;
}
.${tag}-scene-travel-card strong { flex: 1; overflow-wrap: anywhere; font-size: .875rem; font-weight: 600; }
.${tag}-scene-travel-card button { flex: 0 0 auto; min-height: 2rem; }
.${tag}-scene-travel-card button.${tag}-scene-visit { padding: .25rem .65rem; border: 1px solid var(--border); border-radius: .5rem; background: var(--background); }
.${tag}-scene-travel-card button:disabled { cursor: default; opacity: .5; }
.${tag}-scene-travel-card button:last-child { min-width: 1.5rem; padding: 0; font-size: 1rem; color: var(--muted-foreground); }
.${tag}-room-screen[data-mobile="true"] .${tag}-scene-travel-card button { min-width: 44px; min-height: 44px; }
.${tag}-scene-error-trigger { display: flex; align-items: center; justify-content: center; gap: .4rem; min-height: 44px; min-width: 3.5rem; padding: .35rem .65rem; border: 1px solid var(--border); border-radius: 1.5rem; background: var(--popover); color: var(--foreground); font: inherit; font-size: .75rem; cursor: pointer; }
.${tag}-scene-error-trigger[aria-expanded="true"] { border-color: #ed6689; }
.${tag}-scene-notice-chips .${tag}-scene-permission-trigger { min-width: 44px; width: 44px; padding: .35rem; color: #ed6689; border-color: color-mix(in srgb, #ed6689 65%, var(--border)); background: var(--marinara-chat-chrome-panel-bg, var(--popover)); }
.${tag}-scene-error-icon { display: inline-grid; place-items: center; flex: 0 0 auto; width: 1.2rem; height: 1.2rem; border-radius: 50%; background: #ed6689; color: #2c101a; font-weight: 750; font-size: .875rem; line-height: 1; }
.${tag}-scene-error-panel { position: absolute; top: calc(100% + .5rem); left: 0; width: min(26rem, 100%); max-height: max(5rem, calc(var(--villages-scene-visible-height, 100cqh) - 12rem)); overflow-y: auto; box-sizing: border-box; border: 1px solid var(--border); border-radius: .75rem; background: var(--popover); color: var(--foreground); box-shadow: 0 .75rem 2rem #0006; font-size: .8125rem; }
.${tag}-scene-error-head { display: flex; justify-content: space-between; align-items: center; gap: .5rem; padding: .25rem .75rem; border-bottom: 1px solid var(--border); }
.${tag}-scene-error-head h2 { margin: 0; font-size: .875rem; }
.${tag}-scene-error-head button { min-width: 44px; min-height: 44px; background: transparent; color: inherit; border: 0; font: inherit; cursor: pointer; }
.${tag}-scene-error-item + .${tag}-scene-error-item { border-top: 1px solid var(--border); }
.${tag}-scene-error-message { display: flex; align-items: flex-start; gap: .5rem; padding: .75rem; min-height: 44px; box-sizing: border-box; overflow-wrap: anywhere; }
.${tag}-scene-error-item button.${tag}-scene-error-message { width: 100%; flex-direction: column; text-align: left; background: transparent; color: inherit; border: 0; font: inherit; cursor: pointer; }
.${tag}-scene-error-item button.${tag}-scene-error-message span:last-child { text-decoration: underline; }
.${tag}-scene-error-detail { padding: 0 .75rem .75rem; overflow-wrap: anywhere; }
.${tag}-scene-error-detail p { margin: 0 0 .75rem; white-space: pre-wrap; }
.${tag}-scene-error-detail button { min-height: 44px; max-width: 100%; padding: .35rem .5rem; margin-top: .35rem; background: var(--secondary); border: 1px solid var(--border); border-radius: .5rem; color: inherit; font: inherit; cursor: pointer; white-space: normal; overflow-wrap: anywhere; }
.${tag}-scene-error-actions { display: flex; flex-wrap: wrap; gap: .35rem; }
.${tag}-scene-error-trigger:focus-visible, .${tag}-scene-error-panel button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.${tag}-scene-modal-errors { position: relative; margin-bottom: .5rem; }
.${tag}-scene-modal-errors .${tag}-scene-error-panel { z-index: 40; }
@media (min-width: 768px) {
  .${tag}-room-screen .${tag}-chat-vn-row { padding: 1rem; gap: 1rem; }
  .${tag}-room-screen .${tag}-chat-input { padding: .375rem .75rem; gap: .5rem; }
}
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-send { width: 44px; height: 44px; }
.${tag}-room-screen .${tag}-chat-input .${tag}-chat-send[aria-label="Resend"] { width: auto; padding-inline: .5rem; font-size: .75rem; }
.${tag}-room-screen[data-mobile="true"] .${tag}-room-actions-menu > :is(button, select) { min-height: 44px; }
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-vn-row { padding: .75rem; gap: .75rem; }
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-input { padding: 0 .5rem; gap: .25rem; min-height: 44px; }
/* 16px prevents mobile Safari zooming on focus; desktop uses Engine's 14px text. */
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-input > .${tag}-textarea { font-size: 1rem; }

/* A Scene modal temporarily covers the floating usage badge as well as the stage. */
:is(body, :fullscreen):has(${tag}[data-scene-play] [aria-modal="true"]) > aside[aria-label="Villages AI usage"] { visibility: hidden; }

.${tag}-chat-keyboard-done { display: none; }
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-vn { padding:.5rem; gap:.375rem; }
${tag}[data-scene-keyboard] .${tag}-room-screen[data-mobile="true"] .${tag}-chat-vn:has(.${tag}-composer)
  > :is(.${tag}-chat-log, .${tag}-chat-vn-card, .${tag}-scene-dock-tools) { display: none; }
${tag}[data-scene-keyboard] .${tag}-room-screen[data-mobile="true"] .${tag}-composer-row { flex-wrap: nowrap; gap: .375rem; }
${tag}[data-scene-keyboard] .${tag}-room-screen[data-mobile="true"] .${tag}-chat-keyboard-done {
  display: block; flex: 0 0 auto; min-height: 44px; min-width: 44px; padding: 0 .625rem;
  border: 1px solid var(--border); border-radius: .75rem; font: inherit; font-size: .8125rem;
  color: var(--foreground); background: var(--popover); cursor: pointer;
}
/* Large artwork overlaps inside stable left/right groups, with a shared raised floor. */
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-stage { padding-left: 0; padding-right: 0; }
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-stage .${tag}-chat-cast > .${tag}-chat-cast-person[data-character-id] {
  --cast-image-height: min(120cqw, 68cqh);
  --cast-lift: clamp(0px, calc(var(--villages-scene-resting-dock-height, 13.25rem) - min(30cqw, 17cqh) + var(--cast-depth, 0px)), 20cqh);
  left: calc(var(--cast-center) - var(--cast-display-width) / 2);
  bottom: var(--cast-lift); height: var(--cast-image-height); z-index: 1;
}
${tag}[data-scene-keyboard] .${tag}-room-screen[data-mobile="true"] .${tag}-chat-stage .${tag}-chat-cast > .${tag}-chat-cast-person[data-sprite="true"] {
  /* Keep faces in the visible strip while preserving the art and background scale. */
  bottom: max(var(--cast-lift), calc(var(--villages-scene-dock-bottom, 0px) + var(--villages-scene-stage-offset, 0px) - var(--cast-image-height) + 8rem));
}
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-stage .${tag}-chat-cast > .${tag}-chat-cast-person[data-active="true"] { z-index: 3; }
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-cast-person[data-sprite="true"] > span:not(.${tag}-avatar) { display: none; }
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-stage .${tag}-chat-cast > .${tag}-chat-cast-person[data-sprite="false"] {
  width: 80px; height: auto; bottom: auto; top: max(0px, calc(100% - var(--cast-image-height) - var(--cast-lift) + min(10.5cqw, 10cqh)));
  left: calc(var(--cast-center) - 40px); justify-content: flex-start; gap: .25rem;
}
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-cast-person[data-sprite="false"] > .${tag}-avatar { width: 80px; height: 80px; box-sizing: border-box; flex: none; }
.${tag}-room-screen[data-mobile="true"] .${tag}-chat-cast-person[data-sprite="false"] > span:not(.${tag}-avatar) { position: static; max-width: 100%; white-space: normal; overflow-wrap: anywhere; text-align: center; font-size: .75rem; }


/* Scene controls share the Village palette; empty daytime stages keep their blue sky. */
.${tag}-room-screen[data-reader-theme=night] { ${STORYBOOK_NIGHT_PALETTE} }
.${tag}-room-screen[data-reader-theme=day] {
  ${STORYBOOK_DAY_PALETTE}
  --popover:#f7f8f5; --secondary:#e0e6e1; --foreground:#213e36; --muted-foreground:#526b61;
}
.${tag}-room-screen[data-reader-theme=day] .${tag}-chat-scene { background:var(--background); }
.${tag}-room-screen .${tag}-chat-head { display:grid; grid-template-columns:minmax(0,1fr) auto; grid-template-rows:auto auto; align-items:start; gap:.5rem; }
.${tag}-room-screen .${tag}-room-place { grid-column:1; max-width:min(18rem,100%); justify-self:start; }
.${tag}-room-screen .${tag}-chat-actions { grid-column:2; grid-row:1; }
.${tag}-room-screen .${tag}-scene-notice-chips { grid-column:1; grid-row:2; flex-wrap:wrap; }
.${tag}-room-screen .${tag}-room-place,
.${tag}-room-screen .${tag}-room-actions-trigger,
.${tag}-room-screen .${tag}-room-notices-trigger { background:var(--popover); }
.${tag}-room-screen .${tag}-room-actions-trigger { width:44px; height:44px; }
.${tag}-room-screen .${tag}-room-actions-menu {
  display:grid; grid-template-columns:44px; width:auto; gap:.25rem; padding:.375rem;
  background:transparent; border:0; box-shadow:none; overflow-y:auto; max-height:max(3rem,calc(var(--villages-scene-visible-height,100cqh) - 4.5rem));
}
.${tag}-room-screen .${tag}-room-actions-menu button {
  display:grid; place-items:center; width:44px; min-width:44px; box-sizing:border-box; height:44px; padding:.6rem;
  background:var(--popover); border:1px solid var(--border); border-radius:.75rem;
  box-shadow:0 .15rem .4rem #0002; animation:villages-scene-action-in .16s both;
}
.${tag}-room-screen .${tag}-room-actions-menu:has(.villages-plan-time) { grid-template-columns:max-content; justify-items:end; }
.${tag}-room-screen .${tag}-room-actions-menu button.villages-plan-time { grid-column:1 / -1; justify-self:end; width:auto; display:flex; gap:.4rem; align-items:center; }
.${tag}-room-screen .${tag}-room-actions-menu button:disabled { opacity:1; color:var(--muted-foreground); }
.${tag}-room-actions-menu button:nth-child(2) { animation-delay:20ms; }
.${tag}-room-actions-menu button:nth-child(3) { animation-delay:40ms; }
.${tag}-room-actions-menu button:nth-child(4) { animation-delay:60ms; }
.${tag}-room-actions-menu button:nth-child(5) { animation-delay:80ms; }
.${tag}-room-actions-menu button:nth-child(6) { animation-delay:100ms; }
.${tag}-room-actions-menu button:nth-child(7) { animation-delay:120ms; }
.${tag}-room-actions-menu button:nth-child(8) { animation-delay:140ms; }
@keyframes villages-scene-action-in { from { opacity:0; transform:translateX(-12px); } to { opacity:1; transform:translateX(0); } }
.${tag}-room-screen .${tag}-chat-cast { pointer-events:none; }
.villages-scene-portrait-trigger { position:absolute; inset:0; z-index:2; border:0; padding:0; background:transparent; cursor:pointer; pointer-events:auto; }
.${tag}-room-screen[data-mobile="true"] .villages-scene-portrait-trigger { left:50%; right:auto; width:min(100%,max(44px,var(--portrait-action-width))); translate:-50% 0; }
/* Keep the center of the tap target above a growing dialogue dock. */
.${tag}-room-screen[data-mobile="true"] [data-sprite="true"] > .villages-scene-portrait-trigger { bottom: 28%; }
.villages-scene-portrait-trigger:focus-visible { outline:2px solid var(--primary); outline-offset:-2px; border-radius:.75rem; }
.villages-scene-portrait-actions { position:absolute; top:38%; left:82%; z-index:4; pointer-events:auto; display:grid; gap:.25rem; color:var(--foreground); text-shadow:none; font-size:1rem; }
.villages-scene-portrait-actions[data-left="true"] { left:auto; right:82%; }
.${tag}-room-screen .${tag}-chat-stage:has(.villages-scene-portrait-actions) { z-index:15; pointer-events:none; }
.${tag}-room-screen .${tag}-chat-stage .${tag}-chat-cast > .${tag}-chat-cast-person:has(.villages-scene-portrait-actions) { z-index:4; }
.villages-scene-portrait-move { display:grid; place-items:center; width:44px; height:44px; padding:.6rem; color:var(--foreground); background:var(--popover); border:1px solid var(--menu-control-border,var(--foreground)); border-radius:.75rem; box-shadow:0 .15rem .4rem #0002; }
.villages-scene-portrait-move svg, .villages-scene-move-with h3 svg { width:20px; height:20px; }
.villages-scene-portrait-actions[data-form="true"] { top:24%; }
.villages-scene-move-with { width:min(25rem,40vw); display:grid; gap:.75rem; padding:1rem; max-height:calc(var(--villages-scene-visible-height,100cqh) - 7rem); overflow:auto; border:1px solid var(--border); border-radius:.85rem; background:var(--popover); box-shadow:0 .4rem 1.2rem #0005; }
.villages-scene-move-with h3 { margin:0; display:flex; align-items:center; gap:.5rem; }
.villages-scene-move-with label { display:grid; gap:.3rem; text-align:left; }
.villages-scene-move-with :is(select, textarea, button) { color:var(--foreground); background:var(--popover); border:1px solid var(--foreground); border-radius:.45rem; font:inherit; padding:.4rem .6rem; }
.villages-scene-move-with option { color:var(--foreground); background:var(--popover); }
.villages-scene-portrait-move:focus-visible,
.villages-scene-move-with :is(select, textarea, button):focus-visible { outline:2px solid var(--foreground); outline-offset:2px; }
.villages-scene-move-with button[type=submit]:enabled { color:var(--primary-foreground); background:var(--primary); }
.villages-scene-move-with button:disabled { color:var(--muted-foreground); opacity:.65; }
.villages-scene-move-with textarea { min-height:4.5rem; resize:vertical; }
.villages-scene-move-with footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:.5rem; }
.${tag}-room-screen[data-mobile="true"] .villages-scene-portrait-actions[data-form="true"] { position:fixed; z-index:15; inset:auto .75rem calc(12rem + env(safe-area-inset-bottom)) .75rem; }
.${tag}-room-screen[data-mobile="true"] .villages-scene-move-with { width:100%; box-sizing:border-box; }
@media(prefers-reduced-motion:reduce) {
  .${tag}-room-screen .${tag}-room-actions-menu button { animation:none; }
  .${tag}-room-screen .${tag}-chat-cast-person { transition:none!important; }
}
.${tag}-room-screen[data-mobile=true] .${tag}-room-actions-menu { grid-template-columns:repeat(3,44px); }
.${tag}-room-screen .${tag}-room-actions-menu svg,
.${tag}-scene-dock-tools svg { width:20px; height:20px; }
.${tag}-room-screen .villages-dialogue-reader {
  background:var(--popover); color:var(--foreground); border:0; border-radius:.75rem; box-shadow:none;
}
.${tag}-room-screen .villages-dialogue-reader[aria-hidden=true] { visibility:hidden; }
.${tag}-room-screen .villages-dialogue-reader .${tag}-chat-vn-row { display:block; padding:.625rem .75rem; height:auto; box-sizing:content-box; }
.${tag}-room-screen .villages-dialogue-reader .${tag}-chat-vn-reading {
  height:auto; min-height:0; max-height:var(--villages-reading-page-height,7.5rem);
  overflow:hidden; padding-right:.25rem; font-size:1rem; line-height:1.5;
}
.${tag}-room-screen .${tag}-chat-vn-reading :is(.${tag}-chat-vn-text,.${tag}-chat-vn-beat) { margin:0; font-size:inherit; line-height:inherit; }
.${tag}-room-screen .villages-reader-icon .${tag}-chat-vn-portrait { width:28px; height:28px; border-radius:.4rem; flex:none; }
.${tag}-scene-dock-tools { display:flex; align-items:center; gap:.375rem; }
.${tag}-room-screen .${tag}-composer-row[hidden] { display:none; }
.${tag}-scene-dock-tools button { display:inline-flex; align-items:center; justify-content:center; gap:.375rem; min-height:36px; min-width:36px; padding:.375rem .65rem; border:1px solid var(--border); border-radius:.6rem; color:var(--foreground); background:var(--popover); font:inherit; font-size:.8125rem; cursor:pointer; }
.villages-scene-invitation button { min-height:44px; max-width:100%; padding:.5rem .75rem; border:1px solid var(--border); border-radius:.6rem; background:var(--primary); color:var(--primary-foreground); font:inherit; font-weight:600; overflow-wrap:anywhere; cursor:pointer; }
.villages-scene-invitation button:disabled { opacity:.6; cursor:default; }
.${tag}-scene-dock-tools .${tag}-scene-move-trigger { margin-right:auto; }
.${tag}-scene-dock-tools .${tag}-chat-vn-button { background:var(--primary); color:var(--primary-foreground); font-weight:600; }
.${tag}-scene-dock-tools button:disabled { opacity:.45; cursor:default; }
.${tag}-scene-dock-tools button:focus-visible { outline:2px solid var(--primary); outline-offset:2px; }
.${tag}-room-screen .${tag}-chat-input { background:var(--popover); box-shadow:none; border:1px solid var(--border); border-radius:.75rem; }
.${tag}-room-screen .${tag}-chat-input:has(textarea:focus) { outline:2px solid var(--primary); outline-offset:1px; }
.${tag}-room-screen .${tag}-chat-input textarea:disabled { opacity:.55; }
.${tag}-room-screen[data-mobile=true] .${tag}-scene-dock-tools button { min-height:44px; min-width:44px; }
`;
