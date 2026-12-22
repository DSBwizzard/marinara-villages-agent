import handwriting from "./art/kalam.js";
import { STORYBOOK_VILLAGER_CARD } from "../../shared/storybook-colors.js";

const P = "marinara-capability-villages";

export const DOSSIER_STYLES = `
@font-face{font-family:Villages Notebook;src:url("${handwriting}") format("truetype");font-weight:400;font-style:normal;font-display:swap}
.${P}-people-session{height:100%;min-height:0}.${P}-people-session[hidden]{display:none}
.${P}-people-layout{height:100%;min-height:0;min-width:0;width:100%;margin:0;display:grid;grid-template-columns:clamp(280px,27%,420px) minmax(0,1fr);gap:36px}
.${P}-people-index{height:100%;min-height:0;min-width:0}
.${P}-people-layout:has(.${P}-npc-encounters){grid-template-columns:minmax(0,1fr)}
.${P}-npc-encounters{min-width:0;min-height:0;height:100%;display:grid;grid-template-columns:clamp(230px,30%,320px) minmax(0,1fr);gap:30px}
.${P}-npc-index{min-width:0;min-height:0;display:flex;flex-direction:column}
.${P}-npc-list{min-height:0;overflow-y:auto;scrollbar-width:thin;flex:1}
.${P}-npc-recent{font-size:20px;font-style:italic;font-weight:400;margin:0 0 8px}
.${P}-npc-row{border-bottom:1px solid var(--dossier-line);padding:8px 0}
.${P}-directory-root .${P}-npc-row>button{display:flex;flex-direction:column;gap:4px;width:100%;text-align:left;background:transparent;border:0;padding:12px 4px}
.${P}-directory-root .${P}-npc-row>button[aria-pressed=true]{background:var(--menu-card,#969b7eb0);border-radius:8px;padding:12px}
.${P}-npc-row small{font-size:16px;opacity:.8}
.${P}-npc-row>button>span{font-size:18px;line-height:1.4}
.${P}-npc-detail{min-width:0;min-height:0;overflow-y:auto;scrollbar-width:thin;border-left:1px solid var(--dossier-line);padding:0 10px 20px 30px}
.${P}-npc-detail h1{font-size:44px;line-height:1.15;margin:0 0 6px}
.${P}-npc-detail header>p{font-size:24px;margin:0 0 12px}
.${P}-npc-overview-title{font-size:24px;border-bottom:1px solid var(--dossier-line);margin:0;padding-bottom:8px}
.${P}-npc-detail section>section{border-bottom:1px solid var(--dossier-line);padding:18px 0}
.${P}-npc-detail section>section:last-child{border:0}
.${P}-npc-detail h3{font-size:24px;margin:0 0 6px}
.${P}-npc-detail section>p{white-space:pre-wrap;margin:0}
.${P}-directory-root .${P}-npc-back{display:none}
@container (max-width:740px){
 .${P}-npc-encounters{display:block}
 .${P}-npc-index{height:100%}
 .${P}-npc-detail{display:none;border:0;padding:0 8px 20px 0;height:100%}
 .${P}-npc-encounters[data-detail=true] .${P}-npc-index{display:none}
 .${P}-npc-encounters[data-detail=true] .${P}-npc-detail{display:block}
 .${P}-directory-root .${P}-npc-back{display:block;margin-bottom:18px;background:transparent;border:0;padding-left:0}
}
.${P}-dossier-root,.${P}-directory-root{--dossier-ink:var(--menu-dossier-ink,#f0dfbc);--dossier-line:var(--menu-dossier-line,#a39b8460);--notebook-hand:var(--menu-font,Georgia,serif);color:var(--dossier-ink);background:transparent;box-sizing:border-box;height:100%;min-height:0;min-width:0;overflow:visible;position:relative;font:400 20px/1.6 var(--notebook-hand);padding:0;container-type:size}
.${P}-dossier-root{display:grid;grid-template-columns:minmax(0,1fr) clamp(200px,38%,520px);gap:24px}
.${P}-dossier-root>.${P}-dossier-desk{height:100%;grid-column:1;grid-row:1;position:static}
.${P}-dossier-character{grid-column:2;grid-row:1;min-width:0;min-height:0;height:100%;padding-top:18px;display:flex;align-items:start;justify-content:center;pointer-events:none}
.${P}-dossier-root .${P}-dossier-character>.${P}-dossier-sprite{width:100%;height:100%;overflow:hidden}
.${P}-dossier-root *,.${P}-directory-root *{box-sizing:border-box}
.${P}-dossier-root button,.${P}-directory-root button,.${P}-dossier-root summary{font:inherit;min-height:44px;max-width:100%;color:var(--dossier-ink,#f0dfbc);border:1px solid var(--menu-control-border,#a39b84);border-radius:4px;background:var(--menu-hover,#514157);padding:8px 12px;cursor:pointer;white-space:normal;overflow-wrap:anywhere;box-shadow:none}
.${P}-dossier-root button:disabled,.${P}-directory-root button:disabled{opacity:.55;cursor:default}
.${P}-dossier-root :is(button,input,textarea,select,summary,a,[tabindex]):focus-visible,.${P}-directory-root :is(button,input,select,summary,a):focus-visible{outline:3px solid var(--menu-focus,#dca5ab);outline-offset:3px}
.${P}-dossier-root :is(p,li,small),.${P}-directory-root p{line-height:1.5;overflow-wrap:anywhere}
.${P}-dossier-root :is(h1,h2,h3,h4),.${P}-directory-root :is(h1,h2,h3){color:inherit;font-family:var(--notebook-hand);overflow-wrap:anywhere}
.${P}-dossier-root :is(input,select,textarea),.${P}-directory-root input{color:var(--dossier-ink,#f0dfbc);background:var(--menu-field-day,#54415a70);border:1px solid var(--menu-control-border,#a39b84);border-radius:4px;padding:9px;min-height:44px;max-width:100%;font:inherit}
.${P}-dossier-desk{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;position:relative;background:transparent;padding:0}
.${P}-dossier-book{flex:1;height:auto;min-height:0;min-width:0;display:flex;flex-direction:column;position:static;overflow:auto;scrollbar-width:thin;padding-right:6px}
.${P}-dossier-controls{display:flex;flex-wrap:wrap;align-items:start;gap:10px}
.${P}-dossier-signature-tools{width:100%}
.${P}-description-editor{width:100%;min-width:0}.${P}-description-editor label,.${P}-description-editor textarea{display:block;width:100%}
.${P}-description-editor textarea{resize:vertical;margin:6px 0}
.${P}-dossier-refresh{width:100%;border-top:1px solid var(--dossier-line);padding-top:10px}
.${P}-dossier-identity{flex:none;min-width:0;padding:0 0 16px}
.${P}-dossier-root .${P}-dossier-back{display:none;align-items:center;gap:8px;margin:0 0 16px;padding:4px 0;background:transparent;border:0;font-size:18px;text-align:left}
.${P}-dossier-journal{display:flex;align-items:start;gap:20px;min-width:0}
.${P}-dossier-journal-content{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-content:start}
.${P}-dossier-portrait{width:100%;max-width:240px;aspect-ratio:1;margin:0;overflow:hidden;background:#969b7e70;border-radius:7px}
.${P}-dossier-portrait .${P}-avatar{width:100%;height:100%;max-width:none;max-height:none;border:0;border-radius:0;font-size:48px;background:transparent}
.${P}-dossier-portrait .${P}-avatar img{width:100%;height:100%;object-fit:cover}
.${P}-dossier-journal h1{min-width:0;font:600 clamp(44px,3.2vw,76px)/1.12 var(--notebook-hand);letter-spacing:-.025em;margin:0}
.${P}-dossier-biography{min-width:0}
.${P}-dossier-biography p{margin:4px 0 0;font-size:24px;line-height:1.55;font-style:italic;font-weight:400}
.${P}-signature{flex:none;max-width:280px;margin:22px 0 32px;color:var(--dossier-ink,#f0dfbc)}
.${P}-signature-art{max-width:100%;width:220px;padding:6px;background:#b6ac9a;border-radius:4px}
.${P}-signature-image{display:block;width:auto;height:auto;max-width:100%;max-height:78px;object-fit:contain;object-position:left center;mix-blend-mode:multiply}
.${P}-dossier-root .${P}-signature-art{padding:0;background:transparent;border-radius:0;width:260px}
.${P}-dossier-root .${P}-signature-image{max-height:115px;mix-blend-mode:normal}
.${P}-signature-name{display:block;font:400 28px/1.4 "Villages Notebook","Segoe Print",cursive;overflow-wrap:anywhere;padding:4px 0}
.${P}-signature-name[data-hand="bold"]{font-weight:700}
.${P}-signature-flourish{display:block;width:100%;height:18px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round}
.${P}-signature-controls{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.${P}-dossier-root .${P}-signature-controls button{background:transparent;border:0;padding:3px 0;color:var(--menu-dossier-muted,#d0c1b3);font-size:12px;text-decoration:underline;text-underline-offset:3px}
.${P}-signature>p{font-size:13px}
.${P}-dossier-workspace{display:flex;flex-direction:column;min-width:0;min-height:220px;flex:1}
.${P}-dossier-section-picker{display:none}
.${P}-dossier-tabs{position:relative;display:flex;align-items:end;gap:8px;flex:none;margin:0 0 16px;border-bottom:1px solid var(--dossier-line)}
.${P}-dossier-tabs>div{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}
.${P}-dossier-tabs>div select{field-sizing:content;width:auto;min-height:44px;max-width:145px;padding:3px;border:none;background:transparent;color:inherit;font:400 18px/1.35 var(--notebook-hand);cursor:pointer}
.${P}-dossier-tabs>div select option{color:CanvasText;background:Canvas}
.${P}-profile-homes{border-block:1px solid var(--dossier-line);margin-top:18px}
.${P}-profile-homes summary{display:flex;align-items:center;gap:12px;min-height:52px;cursor:pointer}
.${P}-profile-homes summary::after{content:"›";margin-left:auto;font-size:24px}
.${P}-profile-homes[open] summary::after{transform:rotate(90deg)}
.${P}-dossier-tabs button{background:transparent;color:inherit;border:0;border-bottom:3px solid transparent;border-radius:0;font:400 18px/1.35 var(--notebook-hand);padding:8px 2px;min-height:44px}
.${P}-dossier-tabs button[aria-pressed="true"]{border-bottom-color:var(--menu-tab-line,#d29399);color:var(--menu-selected-ink,#fff0d5);background:transparent}
.${P}-dossier-tabs .${P}-dossier-tools-toggle{display:grid;place-items:center;flex:none;width:44px;margin-left:auto}
.${P}-dossier-root .${P}-dossier-inspect{display:flex;gap:10px;align-items:center}
.${P}-dossier-controls .${P}-signature-controls button{font-size:16px}
.${P}-dossier-root .${P}-dossier-inspect svg{width:26px;height:26px}
.${P}-dossier-inspect[aria-pressed="true"]{color:var(--menu-selected-ink,#f5c4c7)}
.${P}-dossier-content{min-width:0;min-height:0;flex:1;overflow:visible;padding:0 5px 16px 0;display:block}
.${P}-dossier-content>*{min-width:0}
.${P}-dossier-sheet{min-width:0;background:transparent;border:0;border-radius:0;padding:0;box-shadow:none;margin-bottom:22px}
.${P}-dossier-sheet h2,.${P}-dossier-content h2{display:flex;align-items:center;gap:8px;margin:0 0 10px;font:600 30px/1.25 var(--notebook-hand)}
.${P}-dossier-root svg{width:20px;height:20px;flex:none;color:inherit!important}
.${P}-dossier-overview>.${P}-dossier-sheet{padding:0 0 20px;margin:0 0 20px;border-bottom:1px solid var(--dossier-line)}
.${P}-dossier-overview>.${P}-dossier-sheet:last-child{border-bottom:0}
.${P}-dossier-overview>.${P}-dossier-sheet>h2>svg{display:none}
.${P}-dossier-overview p,.${P}-dossier-overview ul{margin:0 0 8px}
.${P}-dossier-warning{padding:10px;border:1px solid var(--menu-warning-line,#c88b8e);background:var(--menu-warning-surface,#593947);color:var(--menu-warning-ink,#ffe0d6)}
.${P}-agenda-actions.${P}-dossier-warning{border-radius:.5rem}
.${P}-agenda-warning-copy{flex:1 1 14rem;min-width:0;font-size:1rem;line-height:1.4;overflow-wrap:anywhere}
.${P}-agenda-warning-copy p{margin:.15rem 0 0}
.${P}-agenda-actions.${P}-dossier-warning>button{min-height:44px;max-width:100%;flex:none}
.${P}-dossier-venues,.${P}-dossier-links{display:grid;gap:16px}
.${P}-dossier-venues article{min-width:0;display:grid;grid-template-columns:110px minmax(0,1fr);gap:16px;align-items:start;border-bottom:1px solid var(--dossier-line);padding-bottom:16px}
.${P}-dossier-venues article>div:last-child{min-width:0}.${P}-dossier-venues h3{font-size:24px;margin:0}
.${P}-dossier-venues .${P}-dossier-polaroid{display:block;width:110px;padding:0;background:transparent;transform:none;box-shadow:none}
.${P}-dossier-polaroid .${P}-pin-photo{display:block;width:100%;height:auto;aspect-ratio:4/3;overflow:hidden;background:var(--menu-hover,#514157)}
.${P}-dossier-polaroid .${P}-pin-photo-empty{height:100%}.${P}-dossier-polaroid .${P}-pin-photo img{width:100%;height:100%;object-fit:contain}
.${P}-dossier-polaroid .${P}-pin-name{display:none}
.${P}-dossier-links button{text-align:left;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px}.${P}-dossier-links button small{grid-column:1}.${P}-dossier-links button>span{grid-column:2;grid-row:1/3;align-self:center}
.${P}-dossier-root .${P}-overlay,.${P}-dossier-root .villages-relationship-card,.${P}-dossier-root .villages-relationship-setup{background:transparent;color:inherit;border:0;border-radius:0;padding:0;box-shadow:none;min-width:0}
.${P}-dossier-root .villages-relationship-grid{display:grid;grid-template-columns:1fr;gap:18px}
.${P}-dossier-root .villages-relationships :is(details,.villages-relationship-tie){border-color:var(--dossier-line)}
.${P}-dossier-root .villages-relationships :is(input,select){background:var(--menu-hover,#514157);color:var(--dossier-ink,#f0dfbc);border-color:var(--menu-control-border,#a39b84)}
.${P}-dossier-root .${P}-memory-library{--memory-panel:transparent;--memory-ink:var(--dossier-ink);color:inherit;min-width:0}
.${P}-dossier-root :is(.${P}-memory-hero,.${P}-memory-card,.${P}-memory-evidence,.${P}-memory-empty){background:transparent;color:inherit;border-color:var(--dossier-line);border-radius:0;box-shadow:none;padding:0}
.${P}-dossier-root .${P}-memory-library :is(p,small,dd,dt,h3,strong),.${P}-dossier-root :is(.${P}-story-scope,.${P}-story-meta,.${P}-empty,.${P}-hint){color:inherit}
.${P}-dossier-root .${P}-memory-hero{display:block}
.${P}-dossier-root .${P}-memory-toolbar{display:flex;flex-wrap:wrap;padding:0}
.${P}-dossier-root .${P}-memory-toolbar select{min-width:0;max-width:100%}
.${P}-dossier-root .${P}-memory-card-top,.${P}-dossier-root .${P}-memory-stats,.${P}-dossier-root .${P}-memory-card-actions{flex-wrap:wrap}
.${P}-dossier-root .${P}-memory-evidence :is(small,blockquote){overflow-wrap:anywhere;min-width:0}
.${P}-dossier-root .${P}-memory-grid{grid-template-columns:1fr;gap:16px}
.${P}-dossier-root .${P}-memory-card{border:0;border-bottom:1px solid var(--dossier-line);padding:12px 0}
.${P}-dossier-root .${P}-memory-details>summary{background:transparent;border:0;box-shadow:none;padding:8px 0}
.${P}-dossier-root .${P}-memory-section{min-width:0}
.${P}-dossier-root .${P}-memory-text{font:400 18px/1.6 var(--notebook-hand)}
.${P}-dossier-root :is(.${P}-memory-card-top,.${P}-memory-section-head,.${P}-memory-pill){font-size:14px}
.${P}-dossier-root .${P}-memory-section-head h3{font-size:23px}
.${P}-directory-paper{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column}
.${P}-directory-root .${P}-dossier-book{overflow:hidden}
.${P}-directory-head{--menu-heading-size:clamp(50px,3.2vw,76px);display:flex;align-items:center;gap:20px;flex:none;margin:0 0 26px}
.${P}-directory-head>.${P}-storybook-heading{flex:none;min-height:44px}
.${P}-directory-search{position:relative;display:block;flex:none;width:100%;max-width:620px;margin:0 0 28px}
.${P}-directory-search svg{position:absolute;left:18px;top:50%;transform:translateY(-50%);width:25px;height:25px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;pointer-events:none}
.${P}-directory-root .${P}-directory-search input{width:100%;min-height:56px;padding:10px 16px 10px 56px;border:1px solid var(--menu-field-border,#b47f92aa);border-radius:13px;background:var(--menu-field,#74536755);font:400 22px/1.4 var(--notebook-hand)}
.${P}-directory-root .${P}-directory-search input[type="search"]:focus-visible{outline-offset:-3px}
.${P}-directory-reading{min-height:0;overflow:hidden;flex:1;container-type:size}
.${P}-directory-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));gap:16px;height:100%;max-height:calc(100cqw + 98px);padding:3px}
.${P}-directory-root .${P}-directory-card{--name-height:50px;--name-gap:4px;position:relative;display:grid;grid-template-rows:minmax(0,1fr) var(--name-height);align-items:center;gap:var(--name-gap);min-width:0;min-height:0;width:100%;padding:10px 10px 5px;border:1px solid var(--menu-card-line,#a39b8470);border-radius:12px;background:${STORYBOOK_VILLAGER_CARD};box-shadow:none;text-align:left;color:var(--dossier-ink,#f0dfbc);container-type:size}
.${P}-directory-root .${P}-directory-card[aria-pressed="true"]{background:var(--menu-card-selected,#b97980bf);border-color:var(--menu-tab-line,#e5a49e)}
.${P}-directory-card .${P}-avatar{--portrait-size:min(var(--portrait-max,100cqw),100cqw,calc(100cqh - var(--name-height) - var(--name-gap)));width:var(--portrait-size);height:var(--portrait-size);justify-self:center;max-width:none;border:0;border-radius:5px;background:var(--menu-avatar,#514157);color:var(--menu-avatar-ink,inherit);font-size:44px;overflow:hidden}
.${P}-directory-card .${P}-avatar img{width:100%;height:100%;object-fit:cover}
.${P}-directory-text{min-width:0;text-align:center}.${P}-directory-card strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font:400 20px/1.25 var(--notebook-hand);overflow-wrap:anywhere}
.${P}-directory-card small{display:block;font-size:12px}
.${P}-directory-text:has(small) strong{-webkit-line-clamp:1}
.${P}-directory-pagination{display:flex;align-items:center;justify-content:center;gap:16px;flex:none;margin-top:12px;font-size:17px}
.${P}-directory-root .${P}-directory-pagination button{min-width:44px;min-height:44px;padding:4px 10px;background:transparent;border-color:var(--dossier-line)}
.${P}-people-sections{display:flex;align-items:stretch;flex:none;margin:0 0 18px;gap:0}
.${P}-directory-root .${P}-people-sections button{flex:1;min-width:0;min-height:48px;border:0;border-bottom:3px solid transparent;border-radius:10px 10px 0 0;background:var(--menu-field,#74536755);padding:10px 8px}
.${P}-directory-root .${P}-people-sections button[aria-pressed=true]{background:var(--menu-card,#969b7eb0);border-bottom-color:var(--menu-selected-ink,#fff0d5);color:var(--menu-selected-ink,#fff0d5)}
.${P}-visitor-overview{background:var(--menu-field,#74536755);border-radius:12px;padding:24px;margin-bottom:22px}
.${P}-visitor-overview>p{font-size:24px;margin-bottom:24px}
.${P}-visitor-actions{display:flex;flex-wrap:wrap;gap:16px;border-top:1px solid var(--dossier-line);padding-top:24px}
.${P}-visitor-actions button{display:flex;align-items:center;justify-content:center;gap:10px;min-width:160px;min-height:52px;padding:10px 18px;border-radius:12px;background:var(--menu-card,#969b7eb0)}
.${P}-dossier-root[data-visitor=true] .${P}-dossier-tabs>div{gap:6px}
.${P}-dossier-root[data-visitor=true] .${P}-dossier-tabs button{background:var(--menu-card,#969b7eb0);border-radius:10px 10px 0 0;padding:10px;font-size:18px}
.${P}-dossier-root[data-visitor=true] .${P}-dossier-tabs button[aria-pressed=true]{background:var(--menu-field,#74536755);border-bottom-color:var(--menu-selected-ink,#fff0d5)}
.${P}-directory-root .${P}-directory-head>button{margin-left:auto;flex:none;width:44px;padding-block:0}
.${P}-directory-root .${P}-directory-head>.${P}-directory-find-visitor{flex:0 1 auto;width:auto;min-width:0;padding-inline:8px;font-size:16px;line-height:1.2}
.villages-founding-overlay:has(>.${P}-visitor-picker){padding:16px;background:#172c3b88}
dialog.villages-founding-dialog.${P}-visitor-picker{position:relative;inset:auto;width:min(960px,100%);height:min(760px,100%);max-height:100%;margin:0;padding:0;border:1px solid var(--menu-card-line,#a39b84);border-radius:18px;background:var(--popover,#393047);color:var(--menu-dossier-ink,#f0dfbc);box-shadow:0 18px 60px #0005;font:400 20px/1.4 var(--menu-font,Georgia,serif)}
.${P}-visitor-picker button{min-height:44px;max-width:100%;padding:8px 12px;border:1px solid var(--menu-card-line,#a39b84);border-radius:8px;background:var(--secondary,#514157);color:inherit;font:inherit;cursor:pointer;overflow-wrap:anywhere}
.${P}-visitor-picker button:disabled{opacity:.55;cursor:default}
.${P}-visitor-picker :is(button,input):focus-visible{outline:3px solid var(--menu-focus,#dca5ab);outline-offset:2px}
.${P}-visitor-picker>header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 24px 8px;background:transparent}
.${P}-visitor-picker>header h3{margin:0;font-size:36px;font-weight:600}
.${P}-visitor-picker>header button{flex:none;width:48px;height:48px}
.${P}-visitor-picker form{display:flex;flex:1;flex-direction:column;min-height:0;overflow:hidden}
.${P}-visitor-picker .${P}-visitor-picker-search{flex:none;padding:8px 24px}
.${P}-visitor-picker label.${P}-directory-search{display:block;max-width:none;margin:0}
.${P}-visitor-picker .${P}-directory-search input{min-height:50px;padding-left:56px;background:var(--menu-field,#74536755);color:inherit;border-color:var(--menu-field-border,#a39b84)}
.${P}-visitor-picker .${P}-visitor-picker-body{flex:1;min-height:0;overflow:hidden;padding:8px 24px}
.${P}-visitor-picker-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));gap:14px;padding:4px;height:100%}
.${P}-visitor-picker button.${P}-visitor-picker-card{position:relative;display:grid;grid-template-rows:minmax(0,1fr) auto;align-items:center;justify-items:center;gap:6px;min-width:0;min-height:0;padding:10px;border:1px solid var(--menu-card-line,#a39b84);border-radius:14px;background:var(--menu-card,#969b7e);font-size:20px;text-align:center;container-type:size}
.${P}-visitor-picker button.${P}-visitor-picker-card[aria-pressed=true]{outline:3px solid var(--menu-tab-line,#d29399);outline-offset:0;background:var(--menu-card-selected,#b97980bf)}
.${P}-visitor-picker-card .${P}-avatar{position:relative;display:grid;place-items:center;width:auto;height:min(100%,100cqw);aspect-ratio:1;max-width:100%;overflow:hidden;border:0;border-radius:7px;background:var(--menu-avatar,#514157);font-size:36px}
.${P}-visitor-picker-card .${P}-avatar img{width:100%;height:100%;object-fit:cover}
.${P}-visitor-picker-name{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.25}
.${P}-visitor-picker-check{position:absolute;top:5px;right:5px;display:grid;place-items:center;width:34px;height:34px;border:2px solid var(--popover,#393047);border-radius:50%;background:var(--menu-tab-line,#d29399);color:var(--popover,#393047);font:700 24px/1 Georgia,serif}
.${P}-visitor-picker-pages{display:flex;align-items:center;justify-content:center;gap:16px;flex:none;padding:4px 24px 12px}
.${P}-visitor-picker-pages button{width:44px;padding:4px}
.${P}-visitor-picker form>footer{display:flex;justify-content:flex-end;align-items:center;gap:12px;flex:none;margin:0 24px;padding:12px 0 16px;border-top:1px solid var(--menu-dossier-line,#a39b8460);background:transparent}
.${P}-visitor-picker form>footer>span{flex:1;min-width:0;overflow-wrap:anywhere}
.${P}-visitor-picker form>footer>button{flex:none;min-width:110px;border-radius:10px}
.${P}-visitor-picker form>footer>button:last-child{background:var(--menu-tab-line,#969b7e);color:var(--popover,#393047);border-color:transparent}
.${P}-visitor-picker form>.${P}-dossier-warning{flex:none;margin:0 24px 8px}
@container village-desk (max-width:700px){
 .villages-founding-overlay:has(>.${P}-visitor-picker){padding:8px}
 dialog.villages-founding-dialog.${P}-visitor-picker{border-radius:14px;font-size:17px}
 .${P}-visitor-picker>header{padding:10px 12px 4px}.${P}-visitor-picker>header h3{font-size:26px}.${P}-visitor-picker>header button{width:44px;height:44px}
 .${P}-visitor-picker .${P}-visitor-picker-search{padding:6px 12px}.${P}-visitor-picker .${P}-visitor-picker-body{padding:6px 12px}
 .${P}-visitor-picker-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.${P}-visitor-picker button.${P}-visitor-picker-card{padding:8px;font-size:17px}
 .${P}-visitor-picker-pages{padding:2px 12px 6px}
 .${P}-visitor-picker form>footer{margin:0 12px;padding:8px 0 10px;flex-wrap:wrap;gap:8px}.${P}-visitor-picker form>footer>span{flex-basis:100%}.${P}-visitor-picker form>footer>button{flex:1;min-width:0}
 .${P}-visitor-picker form>.${P}-dossier-warning{margin:0 12px 6px}
}

@container village-desk (min-width:701px) and (max-width:1500px){
 .${P}-dossier-tabs>div{column-gap:6px}
 .${P}-dossier-tabs>div :is(button,select){font-size:16px}
}
@container village-desk (min-width:701px) and (max-width:1100px){
 .${P}-directory-root .${P}-people-sections button{padding-inline:3px;font-size:16px;white-space:nowrap}

 .${P}-people-layout{grid-template-columns:220px minmax(0,1fr);gap:24px}
 .${P}-directory-head{--menu-heading-size:44px}
 .${P}-dossier-journal h1{font-size:40px}
 .${P}-directory-head{gap:8px}
 .${P}-directory-root .${P}-directory-card{padding:8px 8px 5px}
 .${P}-directory-card strong{font-size:18px}
 .${P}-dossier-root{grid-template-columns:minmax(0,1fr) 120px;gap:12px}
 .${P}-dossier-journal{flex-wrap:wrap;gap:10px}
}
@container village-desk (max-width:700px){
 .${P}-people-layout{display:block}
 .${P}-people-layout[data-profile="true"]{display:block}.${P}-people-layout[data-profile="true"] .${P}-people-index{display:none}
 .${P}-dossier-root,.${P}-directory-root{font-size:17px}
 .${P}-dossier-root{display:grid;grid-template-columns:minmax(0,1fr) clamp(76px,25%,112px);grid-template-rows:auto auto auto auto;gap:0 12px;align-content:start;overflow:auto;container-type:inline-size}
 .${P}-dossier-root>.${P}-dossier-desk,.${P}-dossier-root :is(.${P}-dossier-book,.${P}-dossier-identity,.${P}-dossier-journal,.${P}-dossier-journal-content){display:contents}
 .${P}-dossier-character{grid-column:2;grid-row:1 / span 2;position:static;align-self:center;width:100%;height:104px;padding:0}
 .${P}-dossier-root .${P}-dossier-back{display:inline-flex;grid-column:1;grid-row:1;justify-self:start;margin:0;font-size:17px}
 .${P}-dossier-journal h1{grid-column:1;grid-row:2;align-self:center;font-size:32px;margin:0;padding:5px 0 8px}
 .${P}-dossier-biography{grid-column:1 / -1;grid-row:3;margin-block:8px 14px}
 .${P}-dossier-workspace{grid-column:1 / -1;grid-row:4}
 .${P}-dossier-biography p{font-size:18px}
 .${P}-signature{max-width:240px}
 .${P}-dossier-workspace{min-height:0;flex:none}
 .${P}-dossier-section-picker{display:flex;flex:1;min-width:0}
 .${P}-dossier-section-picker select{flex:1;min-width:0}
 .${P}-dossier-tabs{position:sticky;top:0;z-index:7;background:var(--menu-dossier-tabs,#302d47f5);padding:8px 0;margin:0 0 8px}
 .${P}-dossier-tabs>div{display:none}
 .${P}-dossier-content{overflow:visible;flex:none;padding:8px 0 18px}
 .${P}-dossier-content h2{font-size:27px}
 .${P}-visitor-overview{padding:18px}
 .${P}-visitor-actions{gap:10px;padding-top:18px}
 .${P}-visitor-actions button{min-width:0;flex:1 1 140px}
 .${P}-dossier-venues article{grid-template-columns:1fr}
 .${P}-dossier-root .${P}-agenda-days{grid-template-columns:1fr;gap:12px}
 .${P}-directory-head{--menu-heading-size:40px;margin-bottom:20px;gap:12px}
 .${P}-directory-search{margin-bottom:22px}
 .${P}-directory-root .${P}-directory-search input{font-size:18px;min-height:50px;padding-left:46px}
 .${P}-directory-search svg{left:14px;width:22px;height:22px}
 .${P}-directory-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;max-height:318px}
 .${P}-directory-root .${P}-directory-card{--portrait-max:74px;padding:8px 8px 5px}
 .${P}-directory-card strong{font-size:19px}
}
@media(max-height:700px){
 .${P}-directory-head{--menu-heading-size:32px;margin-bottom:10px}
 .${P}-directory-search{margin-bottom:12px}.${P}-directory-root .${P}-directory-search input{min-height:44px;padding-block:6px;font-size:18px}
 .${P}-dossier-journal h1{font-size:32px}
 .${P}-dossier-biography p{font-size:16px}
 .${P}-dossier-identity{padding-bottom:8px}
 .${P}-dossier-tabs{margin-bottom:6px}
 .${P}-dossier-tabs>div{gap:4px 8px}
 .${P}-dossier-tabs>div button{font-size:17px;padding-inline:2px}
}
@media(prefers-reduced-motion:reduce){.${P}-dossier-root *,.${P}-directory-root *{transition:none!important;animation:none!important}}
`;
