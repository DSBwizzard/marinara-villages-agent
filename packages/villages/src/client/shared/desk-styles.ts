import { STORYBOOK_DAY, STORYBOOK_NIGHT } from "./storybook-colors.js";
import { VENUE_DETAIL_STYLES } from "./venue-detail-styles.js";
import { VENUE_MANAGE_STYLES } from "./venue-manage-styles.js";
const P = "marinara-capability-villages";

export {
  STORYBOOK_DAY as STORYBOOK_DAY_PALETTE,
  STORYBOOK_NIGHT as STORYBOOK_NIGHT_PALETTE,
} from "./storybook-colors.js";
export const DESK_STYLES = `
.${P}-desk-container{height:100%;min-height:0;min-width:0;container:village-desk/inline-size}
.${P}-desk-workspace{height:100%;min-height:0;display:flex;flex-direction:column;position:relative;isolation:isolate}
.${P}-desk-workspace[data-desk]:not([data-desk="none"]){${STORYBOOK_NIGHT}--menu-font:"village-letter-lora",Georgia,serif;--menu-heading-size:clamp(40px,3.6cqw,76px);--menu-rail-width:clamp(210px,20cqw,260px);--menu-art-placement:center bottom/cover no-repeat;display:grid;grid-template-columns:var(--menu-rail-width) minmax(0,1fr);color:var(--foreground);background:var(--background) var(--menu-art) var(--menu-art-placement);overflow:hidden;box-sizing:border-box;font:18px/1.45 var(--menu-font)}
.${P}-desk-workspace[data-theme="day"][data-desk]{
 ${STORYBOOK_DAY}
}
.${P}-desk-workspace[data-desk]:not([data-desk="none"])::before{content:"";position:absolute;inset:0 auto 0 0;width:var(--menu-rail-width);z-index:-2;background:var(--menu-rail,#542d43b0);pointer-events:none}
.${P}-desk-workspace[data-desk]:not([data-desk="none"])::after{content:"";position:absolute;inset:0;z-index:-1;background:var(--menu-art) var(--menu-art-placement);mask:var(--menu-scenery-matte) var(--menu-art-placement);pointer-events:none}
.${P}-desk-workspace[data-desk]:not([data-desk="none"]) *{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:var(--menu-scrollbar,#a2859370) transparent}
.${P}-desk-header{display:flex;flex-direction:column;align-items:stretch;align-self:start;height:85%;gap:18px;min-width:0;min-height:0;overflow:auto;padding:28px 14px 24px;position:relative;z-index:20}
.${P}-desk-header[hidden]{display:none}
.${P}-menu-brand{order:0;text-align:center;font:700 34px/1.1 var(--menu-font);letter-spacing:.025em;margin-bottom:4px}
.${P}-menu-brand>svg{display:block;width:88%;height:auto;max-height:52px;margin:12px auto 0;fill:var(--menu-rose);stroke:none}
.${P}-desk-nav{order:3;display:grid;gap:6px;min-width:0}
.${P}-desk-nav button{position:relative;display:flex;align-items:center;gap:12px;min-width:0;min-height:56px;height:56px;padding:7px 14px;border:0;border-radius:7px;background:transparent;color:inherit;font:400 26px/1.25 var(--menu-font);text-align:left;cursor:pointer}
.${P}-desk-nav button[aria-current="page"]{background:var(--menu-selected);color:var(--menu-selected-ink,#fff0d5)}
.${P}-desk-nav button[aria-current="page"] span::after{content:"";display:block;width:55%;height:3px;margin-top:6px;border-radius:3px;background:var(--foreground)}
.${P}-desk-nav svg{width:30px;height:30px;flex:none;color:inherit!important;animation:none}
.${P}-desk-header .${P}-desk-return{order:1;align-self:center;max-width:100%;min-height:44px;padding:4px;border:0;background:transparent;color:inherit;font:400 20px/1.25 var(--menu-font);cursor:pointer;text-align:left}
.${P}-desk-return-mobile{display:none}
.${P}-desk-nav button:disabled,.${P}-desk-return:disabled{opacity:.6;cursor:default}
.${P}-desk-stage{flex:1;min-width:0;min-height:0;position:relative}
.${P}-desk-workspace:not([data-desk="none"])>.${P}-desk-stage{padding:28px 30px 104px;overflow:hidden}
.${P}-desk-document{height:100%;min-height:0;min-width:0;position:relative}
.${P}-desk-art-error{position:absolute;z-index:40;left:20%;right:3%;top:0;background:#593947;color:#fff0d5;padding:10px;border:1px solid #c88b8e}
.${P}-desk-workspace[data-phase="closing"] .${P}-desk-document{opacity:0}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(button,input,select,textarea,summary){font-family:var(--menu-font);font-size:inherit}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(input,select,textarea){min-height:44px;max-width:100%;padding:8px 12px;background:var(--menu-field);color:var(--foreground);border:1px solid var(--menu-field-border);border-radius:8px;box-shadow:none;accent-color:var(--menu-rose)}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(input[type="checkbox"],input[type="radio"]){min-height:0}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(select option){background:var(--menu-option,#3e334c);color:var(--foreground)}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(input,textarea)::placeholder{color:var(--menu-placeholder,#d0bfc3);opacity:1}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(button){min-height:44px;max-width:100%;padding:8px 16px;background:var(--primary);color:var(--primary-foreground);border:1px solid var(--menu-control-border,#aaaf91);border-radius:5px;cursor:pointer}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(button):disabled{cursor:default;opacity:.55}
.${P}-desk-workspace:not([data-desk="none"]) :is(button,input,textarea,select,summary,a,[tabindex]):focus-visible{outline:3px solid var(--menu-focus,#dca5ab);outline-offset:3px}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(h1,h2,h3,h4){font-family:var(--menu-font);color:var(--foreground)}
.${P}-desk-workspace:where(:not([data-desk="none"])) :where(svg){color:inherit!important;animation:none}
.${P}-desk-workspace .${P}-sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.${P}-desk-workspace:where(:not([data-desk="none"])) .${P}-storybook-heading{display:flex;align-items:center;min-width:0;margin:0;color:inherit;font:600 var(--menu-heading-size)/1.12 var(--menu-font);letter-spacing:-.025em}
.${P}-workspace-body{display:grid;grid-template-columns:clamp(185px,25%,300px) minmax(0,1fr);gap:26px;height:100%;min-height:0;min-width:0;color:inherit;font:inherit;background:transparent}
.${P}-workspace-body:not(:has(>.${P}-workspace-sidebar)){grid-template-columns:minmax(0,1fr)}
.${P}-workspace-sidebar{min-height:0;min-width:0;overflow:auto;padding:0 20px 12px 0;border-right:1px solid var(--border)}
.${P}-workspace-sidebar>.${P}-storybook-heading{margin-bottom:26px}
.${P}-workspace-content{min-height:0;min-width:0;overflow:auto;padding:0 4px 16px 0;background:transparent}
.${P}-workspace-sections{display:grid;gap:4px}
.${P}-workspace-sections button{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:50px;padding:10px 12px;color:inherit;background:transparent;border:1px solid transparent;border-bottom-color:var(--border);border-radius:7px;text-align:left;font:inherit;overflow-wrap:anywhere}
.${P}-workspace-sections button[aria-current="page"]{background:var(--menu-selected);border-color:var(--menu-selected-border,#c78d9370);color:var(--menu-selected-ink,#fff0d5)}
.${P}-workspace-sidebar button:hover:not(:disabled,[aria-current],[aria-pressed="true"]){background:var(--menu-field)}
.${P}-workspace-section-picker{display:none}
.${P}-workspace-content .${P}-root.${P}-sectioned-menu{display:flex;flex-direction:column;height:100%;padding:0;min-height:0;gap:0;background:transparent;color:inherit;font:inherit}
.${P}-workspace-content .${P}-sectioned-menu>.${P}-header{background:transparent;padding:8px 4px 16px;border-bottom:1px solid var(--border);flex:none;color:inherit}
.${P}-workspace-content .${P}-title{font:600 clamp(28px,2.9cqw,50px)/1.15 var(--menu-font);color:inherit;overflow-wrap:anywhere}
.${P}-workspace-content .${P}-menu-content{min-height:0;flex:1;padding:22px 6px 12px;margin:0;overflow:auto;font:18px/1.5 var(--menu-font);background:transparent;border:0}
.${P}-sectioned-menu .${P}-menu-content>.${P}-field{max-width:44rem}
.${P}-sectioned-menu .${P}-menu-content>.${P}-field + .${P}-field{padding-top:12px;border-top:1px solid var(--border)}
.${P}-workspace-content :is(.${P}-panel,.${P}-overlay,.villages-lorebook-card){color:inherit;background:transparent;border-color:var(--border);box-shadow:none}
.${P}-workspace-content .villages-lorebook-header{flex-wrap:wrap;justify-content:start;gap:8px}
.${P}-workspace-content .villages-lorebook-heading{flex:1 0 10rem}
.${P}-workspace-content .villages-lorebook-card :is(.villages-lore-launch,.villages-lorebook-action,.${P}-lore-chip){border-color:var(--menu-field-border);background:var(--secondary);color:var(--foreground)}
.${P}-workspace-content .villages-lorebook-card :is(.villages-lore-launch,.villages-lorebook-action){min-height:44px;padding:7px 10px;font:400 15px/1.3 var(--menu-font);border:1px solid var(--menu-field-border);border-radius:7px}
.${P}-workspace-content .villages-lore-launch svg{stroke:var(--menu-sage)}
.${P}-workspace-content .villages-lorebook-budget{border-top-color:var(--border)}
.${P}-workspace-content .villages-lorebook-option{background:var(--secondary);border-color:var(--menu-field-border)}
.${P}-workspace-content .villages-lorebook-option[data-selected="true"]{background:var(--menu-selected);border-color:var(--menu-tab-line)}
.${P}-workspace-content :is(.${P}-panel-title,.${P}-label,.${P}-hint,.${P}-empty){color:inherit;font-family:var(--menu-font);letter-spacing:0;text-transform:none}
.${P}-workspace-content .${P}-panel-title{font-size:24px}
.${P}-workspace-content .${P}-label{font-size:18px}
.${P}-workspace-content .${P}-menu-content :is(input:not([type="checkbox"],[type="radio"]),select,textarea){background:var(--menu-field);color:var(--foreground);border:1px solid var(--menu-field-border);border-radius:8px;font:400 17px/1.4 var(--menu-font)}
.${P}-workspace-content .${P}-menu-content>.${P}-field:first-child>.${P}-label{font-size:24px}
.${P}-workspace-content .villages-scene-guide{margin:0 0 12px;max-width:42rem}
.${P}-workspace-content .villages-scene-guide summary{width:fit-content;min-height:44px;line-height:1.4;padding:9px 0;cursor:pointer}
.${P}-workspace-content .villages-scene-guide p{line-height:1.55;margin:0 0 14px}
.${P}-workspace-content .${P}-model-rows{background:none;border:0;border-radius:0;border-block:1px solid var(--border)}
.${P}-workspace-content .${P}-model-rows>.${P}-model-row{padding:12px 6px;gap:4px 12px;grid-template-columns:28px minmax(0,1fr) minmax(0,1fr) 14px;font:16px/1.35 var(--menu-font)}
.${P}-workspace-content .${P}-model-icon{min-height:0;background:none}
.${P}-workspace-content .${P}-model-icon svg{width:24px;height:24px}
.${P}-workspace-content .${P}-model-row small{font-size:14px}
.${P}-workspace-content .${P}-model-picker,.${P}-workspace-content .${P}-model-choices button{font:16px/1.45 var(--menu-font)}
@container (max-width:26rem){
 .${P}-workspace-content .${P}-model-rows>.${P}-model-row{grid-template-columns:26px minmax(0,1fr) 12px;padding:10px 4px}
}
.${P}-workspace-content .villages-writing-options{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr))}
.${P}-workspace-content .villages-writing-options .${P}-field{margin:0;gap:6px}
.${P}-workspace-content .villages-writing-options select{min-width:0;width:100%}
.${P}-workspace-content .villages-world-name{display:grid;align-items:end;grid-template-columns:minmax(0,1fr) auto;gap:10px;margin:18px 0}
.${P}-workspace-content .villages-world-name label{display:grid;gap:5px}
.${P}-workspace-content .villages-world-name input{width:100%;min-width:0}
.${P}-workspace-content .villages-world-name [role=alert]{grid-column:1/-1}
.${P}-workspace-content .${P}-sectioned-menu[data-page="village"] .${P}-panel{padding:0;border:none}
.${P}-workspace-content .${P}-sectioned-menu .villages-lorebook-card{padding:14px 0;border:0;border-block:1px solid var(--border);border-radius:0}
.${P}-workspace-content .${P}-send-toggle{min-height:44px;cursor:pointer}
.${P}-workspace-content .${P}-send-toggle input{flex:none;width:19px;height:19px;margin:0}
@container village-desk (max-width:704px) {
 .${P}-workspace-content .villages-writing-options{grid-template-columns:1fr;gap:4px}
 .${P}-workspace-content .villages-writing-options .${P}-field{display:grid;grid-template-columns:32% minmax(0,1fr);align-items:center;margin:0}
 .${P}-workspace-content .villages-writing-options .${P}-field .${P}-label{font-size:16px}
 .${P}-workspace-content .villages-writing-options .${P}-field select{font-size:16px;padding-inline:6px}
}
.${P}-workspace-content :is(.${P}-hint,.${P}-empty){color:var(--muted-foreground)}
.${P}-workspace-content .${P}-menu-content .${P}-hint{font-size:14px;line-height:1.5}
.${P}-workspace-content .${P}-notice-row{color:var(--muted-foreground);background:var(--menu-field);border-color:var(--border)}
.${P}-workspace-content :is(.${P}-row,.${P}-field){min-width:0}
.${P}-workspace-content .${P}-row{flex-wrap:wrap}
.${P}-workspace-content .${P}-button{background:var(--secondary);color:var(--foreground);border:1px solid var(--menu-field-border);border-radius:7px;font:inherit;min-height:44px}
.${P}-workspace-content .${P}-button:not(:disabled):hover{background:var(--menu-hover,#685269)}
.${P}-workspace-content .${P}-button.${P}-danger{color:var(--destructive);border-color:var(--destructive)}
.${P}-sectioned-menu[data-page="visual"] .${P}-venue-card{display:grid;gap:6px;padding:16px}
.${P}-sectioned-menu[data-page="visual"] label:has(>input[type="checkbox"]){display:flex;flex-direction:row;align-items:center;gap:8px;min-height:44px}
.${P}-sectioned-menu[data-page="visual"] .${P}-visual-setting{margin:0}
.${P}-sectioned-menu[data-page="visual"] .${P}-visual-setting + .${P}-visual-setting{border-top:1px solid var(--border);padding-top:10px;margin-top:6px}
.${P}-sectioned-menu .villages-scenery-fields{display:grid;gap:8px;width:min(100%,42rem);min-width:0;margin:14px 0 0;padding:8px 0 0;border:0;border-top:1px solid var(--border);border-radius:0}
.${P}-workspace-content .${P}-venue-profile{position:relative;isolation:isolate;display:flex;flex-direction:column;min-height:100%;max-width:none;margin:0;padding:clamp(16px,3cqw,42px);background:#302d47;color:inherit}
.${P}-venue-navigation{display:flex;flex-wrap:wrap;align-items:start;justify-content:space-between;gap:8px;margin-bottom:6px}
.${P}-workspace-venue-header{padding:0 0 12px}
.${P}-workspace-venue-header .${P}-storybook-heading{display:flex;align-items:center;gap:.35em;margin:0;font:600 clamp(27px,3.6cqw,58px)/1.12 var(--menu-font);letter-spacing:-.025em;overflow-wrap:anywhere}
.${P}-venue-profile:focus-within :is(button,a):focus-visible{outline:2px solid #f0dfbc;outline-offset:2px}
.${P}-workspace-content .${P}-venue-back{flex:none;min-height:44px;margin:0;padding:4px 0;border:0;background:transparent;color:#f0dfbc;font:400 20px/1.3 var(--menu-font);cursor:pointer}
.${P}-workspace-content .${P}-venue-back:is(:hover,:focus,:active){background:transparent;color:#fff0d5}
.${P}-workspace-content .${P}-venue-sections{display:flex;flex-wrap:wrap;gap:clamp(6px,1.5cqw,20px);padding:0;border:0;border-bottom:1px solid var(--border);background:transparent}
.${P}-workspace-content .${P}-venue-sections button{min-width:0;min-height:44px;flex:0 1 auto;padding:6px 4px;background:transparent;color:inherit;border:0;border-bottom:3px solid transparent;border-radius:0;font:400 clamp(16px,2cqw,23px)/1.3 var(--menu-font);cursor:pointer}
.${P}-workspace-content .${P}-venue-sections button[aria-pressed="true"]{border-bottom-color:var(--menu-tab-line);background:transparent;color:#fff0d5}
.${P}-workspace-content .${P}-venue-profile-body{padding:18px 0 0;max-width:none;margin:0}
.${P}-venue-profile::before{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;background:linear-gradient(90deg,#262134f5 0%,#262134df 32%,#26213492 46%,transparent 70%)}
.${P}-venue-profile[data-storybook-backdrop]::before{content:none}
.${P}-workspace-content .${P}-venue-profile[data-storybook-daylight]{background:#b7d5e2;color:#213e36;--venue-ink:#213e36;--venue-muted:#3d5b53;--venue-accent:#41674f;--venue-surface:#e7efdc;--venue-selected:#b9d0b1;--border:#668d8170}
.${P}-venue-profile[data-storybook-daylight]::before{content:"";background:linear-gradient(90deg,#e3eee4fa 0%,#d4e7dfee 34%,#d4e7dfa8 47%,transparent 72%)}
.${P}-venue-profile[data-storybook-daylight] .${P}-storybook-heading{border-color:var(--venue-accent)}
.${P}-venue-profile[data-storybook-daylight] :is(.${P}-venue-zone-picker small,.${P}-venue-assignments small){color:var(--venue-muted)}
.${P}-workspace-content .${P}-venue-profile[data-storybook-daylight] :is(.${P}-venue-back,.${P}-venue-sections button[aria-pressed="true"],.${P}-venue-zone-caption>span){color:var(--venue-ink)}
.${P}-venue-profile[data-storybook-daylight]:not(:where([data-venue-details])) .${P}-venue-zone-picker button[aria-current="true"]{border-inline-start-color:var(--venue-accent);background:var(--venue-selected)}
.${P}-venue-profile[data-storybook-daylight] .${P}-venue-zone-thumb{background:var(--venue-surface);color:var(--venue-ink)}
.${P}-desk-workspace[data-theme="day"] .${P}-venue-profile:not([data-storybook-daylight]){color:#f0dfbc;--foreground:#f0dfbc;--secondary:#514157;--menu-field:#74536755;--menu-field-border:#b47f92aa;--border:#a39b8460;--menu-tab-line:#d29399}
.${P}-venue-profile :is(.${P}-workspace-venue-header,.${P}-venue-sections,.${P}-venue-profile-body){width:min(48%,35rem)}
.${P}-venue-profile .${P}-storybook-heading{padding-bottom:.23em;border-bottom:1px solid #b49a6d}
.${P}-venue-photo{position:absolute;inset:0;z-index:-2;margin:0;pointer-events:none}
.${P}-venue-photo img{display:block;width:100%;height:100%;object-fit:cover}
.${P}-venue-photo .${P}-venue-storybook-photo{object-position:center bottom}
.${P}-venue-zone-photo{position:absolute;inset:0}
@media(prefers-reduced-motion:no-preference){.${P}-venue-zone-photo{transition:opacity .18s ease-out}}
.${P}-venue-summary{min-width:0;font-size:clamp(16px,1.6cqw,23px);line-height:1.45;overflow-wrap:anywhere}
.${P}-workspace-content .${P}-venue-primary{display:inline-block;width:auto;margin:8px 0 0;padding:8px 24px;font:600 clamp(17px,1.7cqw,23px)/1.3 var(--menu-font);min-height:44px;background:#a5ac8b;color:#292938;border:1px solid #a5ac8b;border-radius:6px;cursor:pointer}
.${P}-workspace-content .${P}-venue-primary:disabled{opacity:.65;cursor:default}
.${P}-venue-arrival .${P}-venue-photo{bottom:auto;height:100cqh}
.${P}-venue-zone-navigation{display:grid;grid-template-columns:minmax(0,1fr);overflow:clip;overflow-clip-margin:4px}
.${P}-venue-zone-navigation>section{grid-area:1/1;min-width:0;align-self:start;transition:translate .22s ease}
.${P}-venue-zone-navigation>section[inert]{height:0;visibility:hidden;transition:translate .22s ease,visibility 0s .22s}
.${P}-venue-zone-list[inert]{translate:-100%}
.${P}-venue-zone-editor[inert]{translate:100%}
@media(prefers-reduced-motion:reduce){.${P}-venue-zone-navigation>section,.${P}-venue-zone-navigation>section[inert]{transition:none}}
.${P}-venue-zone-picker{display:grid;max-width:22rem}
.${P}-venue-zone-picker button{position:relative;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:2px 12px;min-height:44px;padding:8px 34px 8px 12px;border:0;border-bottom:1px solid var(--border);border-inline-start:3px solid transparent;border-radius:0;background:transparent;color:inherit;font:inherit;text-align:left;overflow-wrap:anywhere;cursor:pointer}
.${P}-venue-zone-picker button[aria-current="true"]{border-inline-start-color:#d29399;background:#514157aa}
.${P}-venue-zone-chevron{position:absolute;inset-inline-end:10px;top:50%;translate:0 -50%;font-size:1.3em}
.${P}-venue-zone-toolbar{display:grid;grid-template-columns:minmax(0,1fr);align-items:start;gap:10px}
.${P}-venue-zone-toolbar>.${P}-venue-back{justify-self:start}
.${P}-venue-zone-toolbar h2{margin:0;font:inherit;overflow-wrap:anywhere}
.${P}-venue-zone-thumb{display:none}
.${P}-venue-zone-caption{display:contents}
.${P}-venue-zone-picker small,.${P}-venue-assignments small{color:#ded0c2}
.${P}-venue-manage{display:grid;width:min(100%,22rem);gap:12px;align-items:start}
.${P}-venue-manage > .${P}-button{display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:left}
.${P}-venue-people{font-size:16px;line-height:1.35}
.${P}-venue-people h2{font:600 18px/1.3 var(--menu-font);margin:0 0 4px}
.${P}-venue-people p{margin:0}
.${P}-venue-people .${P}-venue-assignments li{justify-content:flex-start;align-items:baseline;gap:4px 12px;padding:5px 0;border:0}
.${P}-venue-manage-heading{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.${P}-venue-manage-heading h2{margin:0}
.villages-access-panel fieldset{display:grid;gap:8px;min-width:0;margin:0;padding:8px;border:1px solid var(--border);border-radius:6px}
.villages-access-panel :is(label,.villages-access-grant,.villages-access-days){display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}
.villages-access-panel :is(select,input[type=time],button){max-width:100%;min-height:40px;font:inherit}
.villages-access-panel :is(select,input[type=time]){color:var(--foreground);background:var(--background);border:1px solid var(--border);border-radius:5px;padding:4px}
.villages-access-hours{display:grid;gap:8px}
.${P}-venue-connections .villages-zone-map-canvas{height:clamp(360px,52dvh,560px);min-height:360px;border:0;background:transparent}
.${P}-venue-connections .villages-zone-map-canvas button.villages-zone-map-tile{min-height:44px;border:1px solid #a39b84;background:#514157;color:#f0dfbc;font-size:clamp(12px,1.6cqw,17px);overflow-wrap:anywhere}
.${P}-venue-connections .villages-zone-map-canvas button[aria-pressed="true"]{border-color:#d29399;background:#654f65}
.${P}-venue-connections .villages-zone-map-canvas :is(line,polyline){stroke:#a5ac8b}
.${P}-venue-connection-choices{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 12px;margin:12px 0 0;padding:0;border:0}
.${P}-venue-connection-choices legend{padding:0}
.${P}-venue-connection-choices label{display:flex;align-items:center;gap:8px;min-height:44px;overflow-wrap:anywhere}
.${P}-venue-connection-choices input{flex:none;margin:0;accent-color:#969b7e}
.villages-founding-dialog.${P}-zone-image-viewer[open]{position:fixed;inset:0;display:block;width:min(44rem,calc(100vw - 2rem));height:fit-content;max-height:calc(100dvh - 2rem);margin:auto;padding:0;border:1px solid #8a7084;border-radius:14px;background:#2d2235;color:#f0dfbc;box-shadow:0 12px 36px #160e22a6;font-family:var(--menu-font,"village-letter-lora",Georgia,serif)}
.${P}-zone-image-viewer::backdrop{background:#17111c66}
.${P}-zone-image-viewer[open]>header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0;padding:8px 10px 6px 14px;background:transparent}
.${P}-zone-image-viewer>header h3{margin:0;font:600 clamp(17px,4vw,22px)/1.2 var(--menu-font,"village-letter-lora",Georgia,serif);overflow-wrap:anywhere}
.${P}-zone-image-viewer>header button{flex:0 0 44px;min-height:44px;padding:0;border:1px solid #8a7084;border-radius:50%;background:#4e3b56;color:inherit;font-size:26px;line-height:1;cursor:pointer}
.${P}-zone-image-viewer>header button:hover{background:#654a66}
.${P}-zone-image-viewer-art{padding:0 8px 8px}
.${P}-zone-image-viewer-art img{display:block;width:100%;height:auto;max-height:min(52dvh,30rem);object-fit:contain;border-radius:8px}
.${P}-zone-artwork-footer{display:grid;justify-items:start;gap:8px;margin-top:4px}
.${P}-zone-artwork-footer>p{margin:0;font-size:15px;line-height:1.4;overflow-wrap:anywhere}
.${P}-zone-artwork-footer .${P}-zone-picture-freeze{margin-bottom:0}
.${P}-workspace-content .villages-zone-map-tile[aria-pressed="true"]{background:var(--menu-selected);border-color:var(--menu-tab-line);box-shadow:none}
.${P}-desk-workspace[data-desk="places"] .${P}-home{--explore-background:transparent;--explore-panel:var(--popover);--explore-surface:var(--secondary);--explore-text:var(--foreground);--explore-muted:var(--muted-foreground);--explore-border:var(--border);--explore-selected:var(--menu-rose);background:transparent;color:inherit;border:0;border-radius:0;box-shadow:none;padding:0;font:inherit;overflow:visible}
.${P}-desk-workspace[data-desk="places"] .${P}-home>.${P}-room{height:100%;display:block;overflow:hidden;background:transparent}
.${P}-desk-workspace[data-desk="places"] :is(.${P}-home-bar,.${P}-explore-nav){display:none}
.${P}-desk-workspace[data-desk="mailbox"] .villages-mailbox-overlay{position:relative;inset:auto;height:100%;padding:0;background:transparent;z-index:auto}
.${P}-desk-workspace[data-desk="mailbox"] .villages-mailbox-dialog{width:100%;height:100%;max-height:100%;padding:0;border:0;background:transparent;box-shadow:none;color:inherit;font:inherit}
.${P}-desk-workspace[data-desk="mailbox"] .villages-mailbox-dialog>header{background:transparent;color:inherit;padding:0 0 24px}
.${P}-desk-workspace[data-desk="mailbox"] .villages-mailbox-title{flex-wrap:wrap;gap:10px 18px}
.${P}-desk-workspace[data-desk="mailbox"] .villages-mailbox-dialog>header>button{color:inherit}
.${P}-desk-workspace[data-desk="mailbox"] .villages-mailbox-dialog>header>button[aria-label="Close Mailbox"]{font:28px/1 var(--menu-font);padding:0;flex:none}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-layout{grid-template-columns:minmax(200px,30%) minmax(0,1fr);padding:0;gap:26px}
.${P}-desk-workspace[data-desk="mailbox"] :is(.villages-letter-list,.villages-letter-paper){background:transparent;color:inherit;border:0;border-radius:0;box-shadow:none}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-list{padding:0 20px 0 0;border-right:1px solid var(--border)}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-paper{padding:0 0 8px}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-row[aria-pressed="true"]{background:var(--menu-selected);color:var(--menu-selected-ink,#fff0d5);border-color:var(--menu-selected-border,#c78d9370);box-shadow:none}
.${P}-desk-workspace[data-desk="mailbox"] .villages-mailbox-dialog :is(button,select,input,textarea){font-family:var(--menu-font)}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-compose-fields{flex:none;margin:16px 0;align-content:start}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-compose-fields :is(select,textarea){background:var(--menu-field);border-color:var(--menu-field-border);border-radius:8px}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-compose-fields + .villages-letter-actions{margin:0}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-empty{color:var(--muted-foreground);margin:14px 0}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-error{color:var(--menu-warning-ink,#f3c2b8)}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-pages{container-type:size}
.villages-keepsake{margin:12px 0;max-width:28rem;display:grid;justify-items:start;gap:8px}
.villages-keepsake small{display:block;color:var(--muted-foreground);margin-top:3px}
.villages-keepsake button{background:var(--secondary);color:var(--foreground);border:1px solid var(--menu-field-border);min-height:44px;padding:6px 12px;border-radius:7px}
.${P}-desk-workspace[data-desk="mailbox"] .villages-letter-signature .${P}-signature-image{max-height:min(6rem,25cqh)}
@container village-desk (max-width:1050px){
 .${P}-workspace-content .${P}-maps-saved-row{grid-template-columns:72px minmax(0,1fr) auto;gap:8px;padding:10px 0;background:none;border:0;border-bottom:1px solid var(--border);border-radius:0}
 .${P}-workspace-content .${P}-sectioned-menu[data-page="village"] .${P}-menu-content>p{margin:0 0 12px}
 .${P}-workspace-content .${P}-menu-content .${P}-maps-settings>.${P}-row{display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:8px}
 .${P}-workspace-content .${P}-maps-settings h3{margin:0}
 .${P}-workspace-content .${P}-maps-saved-row img{width:72px;height:52px}
 .${P}-workspace-content .${P}-maps-saved-row>button{justify-self:end;padding-inline:9px}
}
@container village-desk (max-width:1050px) and (min-width:701px){
 .${P}-desk-workspace[data-desk]:not([data-desk="none"]){--menu-heading-size:36px}
 .${P}-desk-workspace:not([data-desk="none"])>.${P}-desk-stage{padding:24px 20px 80px}
 .${P}-workspace-body,.${P}-desk-workspace[data-desk="places"] .${P}-home>.${P}-room{grid-template-columns:190px minmax(0,1fr);gap:18px}
 .${P}-desk-nav button{gap:10px;padding-inline:10px}
 .${P}-desk-header .${P}-desk-return{font-size:17px}
}
@container village-desk (max-width:704px){
 .${P}-desk-workspace[data-desk]:not([data-desk="none"]){--menu-heading-size:38px;display:flex;font-size:17px;background-size:auto calc(100% - var(--menu-bottom-nav-height));background-position:right top}
 .${P}-desk-workspace[data-desk]:not([data-desk="none"])::before{display:none}
 .${P}-desk-workspace[data-desk]:not([data-desk="none"])::after{
  inset:0 0 var(--menu-bottom-nav-height);mask:none;
  background:radial-gradient(ellipse 64% 28% at 100% 0%,color-mix(in srgb,var(--background) 83%,transparent),transparent),
   linear-gradient(to top,color-mix(in srgb,var(--background) 90%,transparent),transparent 23%)
 }
 .${P}-desk-workspace[data-desk="settings"]:not([data-desk="none"])::after{
  inset:0;background:linear-gradient(to top,var(--background) 56px,color-mix(in srgb,var(--background) 84%,transparent) 125px,transparent 230px),
  radial-gradient(ellipse 54% 25% at 100% 0%,color-mix(in srgb,var(--background) 90%,transparent),transparent)
 }
 .${P}-desk-workspace[data-desk="mailbox"]:has(.villages-mailbox-dialog[data-reading=true])>.${P}-desk-header{display:none}
 .${P}-desk-header{order:1;flex:none;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));height:var(--menu-bottom-nav-height);align-self:stretch;gap:0;padding:0;border-top:1px solid var(--border);background:var(--menu-bottom-nav-surface,var(--popover));overflow:visible}
 .${P}-menu-brand,.${P}-desk-return-desktop{display:none}
 .${P}-desk-nav{grid-column:2/-1;grid-row:1;grid-template-columns:repeat(4,minmax(0,1fr));gap:0}
 .${P}-desk-return-mobile{display:contents}
 .${P}-desk-header .${P}-desk-return,.${P}-desk-nav button{order:2;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;align-self:stretch;gap:2px;height:auto;min-height:44px;border-radius:0;padding:5px 0 10px;margin:0;font:400 clamp(12px,3.7cqw,14px)/1.2 var(--menu-font);text-align:center}
 .${P}-desk-header .${P}-desk-return{grid-column:1;grid-row:1;order:0}
 .${P}-desk-nav button:nth-child(2){order:1}
 .${P}-desk-return-mobile span{font-size:22px;line-height:22px}
 .${P}-desk-nav svg{width:22px;height:22px}
 .${P}-desk-nav button[aria-current="page"]{background:none;color:inherit}
 .${P}-desk-nav button[aria-current="page"] span::after{position:absolute;inset:auto 1px 3px;width:auto;margin:0;background:var(--menu-selected-ink,var(--menu-tab-line))}
 .${P}-desk-header button:focus-visible{outline-offset:-3px}
 .${P}-desk-workspace:not([data-desk="none"])>.${P}-desk-stage{margin:0;padding:16px 12px 0;overflow-x:clip;overflow-y:auto;overscroll-behavior:contain}
 .${P}-desk-workspace:is([data-desk="people"],[data-desk="mailbox"])>.${P}-desk-stage{overflow:hidden}
 .${P}-desk-workspace[data-desk="settings"] .${P}-desk-document{height:auto;min-height:100%}
 .${P}-desk-workspace[data-desk="settings"] .${P}-workspace-body{padding-bottom:72px}
 .${P}-desk-workspace[data-desk="settings"] .${P}-workspace-sidebar{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
 .${P}-desk-workspace[data-desk="settings"] .${P}-workspace-sidebar .${P}-storybook-heading{font-size:clamp(28px,7.6cqw,36px);margin:0}
 .${P}-desk-workspace[data-desk="settings"] .${P}-workspace-section-picker{min-width:0;flex:1 1 208px}
 .${P}-desk-workspace[data-desk="settings"] .${P}-workspace-section-picker select{font-size:16px;min-width:0;padding-inline:8px}
 .${P}-desk-workspace[data-desk="settings"] .${P}-sectioned-menu>.${P}-header{display:contents}
 .${P}-desk-workspace[data-desk="settings"] .${P}-sectioned-menu>.${P}-header>div:has(>.${P}-title){position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
 .${P}-desk-workspace[data-desk="places"]:not([data-venue])>.${P}-desk-stage{overflow:hidden;margin-bottom:calc(60px + var(--villages-exploration-inset,0px))}
 .${P}-workspace-body{display:flex;flex-direction:column;height:auto;gap:20px}
 .${P}-workspace-sidebar{flex:none;padding:0;border:0;overflow:visible}
 .${P}-workspace-sidebar>.${P}-storybook-heading{margin:0 0 16px}
 .${P}-workspace-content{overflow:visible;padding:0;flex:none}
 .${P}-workspace-sections{display:none}
 .${P}-workspace-section-picker{display:flex;align-items:center;gap:12px}
 .${P}-workspace-section-picker select{width:100%;background:var(--menu-field);color:var(--foreground);border-color:var(--menu-field-border)}
 .${P}-workspace-content .${P}-root.${P}-sectioned-menu{height:auto}
 .${P}-workspace-content .${P}-sectioned-menu>.${P}-header{padding:0 0 12px}
 .${P}-workspace-content .${P}-menu-content{overflow:visible;flex:none;padding:0;font-size:18px}
 .${P}-workspace-content .${P}-menu-content .${P}-row{flex-direction:column;align-items:stretch;gap:12px}
 .${P}-workspace-content .${P}-menu-content .${P}-row.${P}-send-toggle{flex-direction:row;align-items:center;justify-content:start}
 .${P}-workspace-content .${P}-menu-content .${P}-field{gap:6px;margin-bottom:18px}
 .${P}-workspace-content .${P}-menu-content .${P}-row>.${P}-field{margin:0;flex:none}
 .${P}-workspace-content .${P}-menu-content .${P}-label{font-size:19px}
 .${P}-workspace-content .${P}-menu-content select{width:100%;font-size:18px}
 .${P}-workspace-content .${P}-venue-back{order:0;font-size:20px}
 .${P}-workspace-venue-header{padding-bottom:6px}
 .${P}-workspace-venue-header .${P}-storybook-heading{font-size:clamp(24px,6.5cqw,32px)}
 .${P}-workspace-content .${P}-venue-sections{gap:clamp(10px,4cqw,18px)}
 .${P}-workspace-content .${P}-venue-sections button{flex:none;min-width:44px;padding:6px 0;font-size:clamp(16px,4.5cqw,19px);text-align:left}
 .${P}-workspace-content .${P}-venue-profile-body{padding-top:8px}
 .${P}-venue-profile::before{background:linear-gradient(180deg,#26213480,#262134b8 145px,#262134a6 320px,#26213485)}
 .${P}-venue-profile[data-room-backdrop="true"]::before{background:linear-gradient(180deg,#262134c2,#262134bd 240px,#262134a6 290px,#26213422 420px,#26213415)}
 .${P}-venue-profile[data-storybook-daylight]::before{background:linear-gradient(180deg,#d9e8e0f7,#d9e8e0ee 260px,#d9e8e0c9 520px,#d9e8e080)}
 .${P}-venue-profile[data-storybook-daylight]:not(:where([data-venue-details])) .${P}-venue-zone-picker button:not([aria-current="true"]){background:#e7efdce8}
 .${P}-venue-profile .${P}-venue-photo{bottom:auto;height:100cqh}
 .${P}-venue-profile .${P}-venue-navigation{margin-bottom:4px}
 .${P}-venue-profile :is(.${P}-workspace-venue-header,.${P}-venue-sections,.${P}-venue-profile-body){width:min(100%,30rem)}
 .${P}-venue-profile:not(:where([data-venue-details])):has(.${P}-workspace-about) .${P}-venue-photo{position:relative;inset:auto;z-index:0;order:1;height:clamp(90px,20cqh,165px);flex:none;margin-block:8px 0;overflow:hidden;border-radius:6px}
 .${P}-venue-profile:not(:where([data-venue-details])):has(.${P}-workspace-about) .${P}-venue-photo:empty{display:none}
 .${P}-venue-profile:not(:where([data-venue-details])):has(.${P}-workspace-about) .${P}-venue-photo img{object-position:50% 55%}
 .${P}-venue-profile:not(:where([data-venue-details])):has(.${P}-workspace-about) .${P}-venue-profile-body{order:2}
 .${P}-venue-profile:not(:where([data-venue-details])):has(.${P}-workspace-about) .${P}-venue-primary{margin-top:0}
 .${P}-venue-profile:not(:where([data-venue-details])):has(.${P}-venue-zone-picker:not([inert])){padding-block-end:4px}
 .${P}-venue-zone-picker{max-width:none;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}
 .${P}-venue-zone-picker button{display:grid;grid-template-columns:clamp(38px,12cqw,56px) minmax(0,1fr);gap:6px;min-height:50px;padding:4px 14px 4px 5px;border:1px solid #c2a6a550;border-inline-start:3px solid transparent;border-radius:6px;background:#32273b88}
 .${P}-venue-zone-picker button[aria-current="true"]{background:#5c394ed9}
 .${P}-venue-zone-thumb{display:grid;place-items:center;width:100%;height:39px;overflow:hidden;border-radius:4px;background:#51374c;color:var(--muted-foreground)}
 .${P}-venue-zone-thumb img{display:block;width:100%;height:100%;object-fit:cover}
 .${P}-venue-zone-thumb svg{width:18px;height:18px}
 .${P}-venue-zone-caption{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 4px;min-width:0;line-height:1.1}
 .${P}-venue-zone-caption>span{flex-basis:100%;color:#fff0d5;font-size:clamp(12px,3.65cqw,16px)}
 .${P}-venue-zone-caption small{min-width:0;font-size:clamp(11px,3cqw,13px)}
 .${P}-venue-zone-chevron{inset-inline-end:5px;font-size:17px}
 .${P}-venue-manage-heading h2{font-size:19px}
 .${P}-workspace-content .${P}-venue-manage-heading .${P}-venue-back{font-size:16px}
 .${P}-workspace-content .${P}-venue-zone-toolbar .${P}-venue-back{font-size:16px}
 .${P}-venue-zone-toolbar{gap:0}
 .${P}-venue-zone-details{gap:6px}
 .${P}-venue-summary .${P}-venue-primary{min-width:8rem}
 .${P}-desk-workspace[data-venue="true"] .${P}-workspace-sidebar{display:none}
 .${P}-desk-workspace[data-desk="places"] .${P}-home{height:100%;min-height:0;display:flex}
 .${P}-desk-workspace[data-desk="places"] .${P}-home>.${P}-room{height:100%;display:block;overflow:hidden;padding:0}
 .${P}-desk-workspace[data-desk="mailbox"] .villages-mailbox-dialog>header{padding-bottom:8px;gap:2px}
 .${P}-desk-workspace[data-desk="mailbox"] .villages-mail-pages{background:radial-gradient(ellipse closest-side at center,var(--background) 32%,transparent 100%)}
 .${P}-desk-workspace[data-desk="mailbox"] .villages-letter-face{background:var(--menu-avatar,#b5bc98);color:var(--menu-avatar-ink,#292938)}
 .${P}-desk-workspace[data-desk="mailbox"]:has(.villages-mailbox-dialog[data-reading=true]){background-size:auto 100%}
 .${P}-desk-workspace[data-desk="mailbox"] .villages-letter-compose-fields{margin:12px 0;gap:12px}
 .${P}-desk-workspace[data-desk="mailbox"] .villages-letter-compose-fields textarea{min-height:clamp(96px,16vh,144px)}
 .${P}-desk-workspace[data-desk="mailbox"] .villages-letter-layout{padding:0;gap:0}
 .${P}-desk-workspace[data-desk="mailbox"] .villages-letter-list{padding:0;border:0}
 .${P}-desk-workspace[data-desk="mailbox"] .villages-letter-paper{padding:0}
}
@media(max-height:700px){
 @container village-desk (min-width:701px){
  .${P}-desk-workspace:not([data-desk="none"])>.${P}-desk-stage{padding-bottom:60px}
  .${P}-desk-header{padding-block:12px;gap:12px}
  .${P}-menu-brand{font-size:28px}.${P}-menu-brand>svg{height:28px;margin-top:6px}
  .${P}-desk-nav button{min-height:44px;height:44px;padding-block:4px;font-size:21px}
  .${P}-desk-nav svg{width:26px;height:26px}
 }
}
@media(max-height:700px){@container village-desk (max-width:700px){
 .${P}-desk-workspace[data-desk]:not([data-desk="none"]){--menu-heading-size:30px}
 .${P}-desk-workspace:not([data-desk="none"])>.${P}-desk-stage{padding-top:10px;padding-bottom:0}
}}
@container village-desk (max-width:704px){
 .${P}-desk-workspace:is([data-phone-navigation],[data-desk="places"]:not([data-venue]):has(.${P}-locations-directory:not([data-view="desktop"]))){display:flex;background-size:auto calc(100% - var(--menu-bottom-nav-height));background-position:right top}
 .${P}-desk-workspace:is([data-phone-navigation],[data-desk="places"]:not([data-venue]):has(.${P}-locations-directory:not([data-view="desktop"])))>.${P}-desk-header{display:none}
 .${P}-desk-workspace[data-phone-navigation]>.${P}-desk-stage,
 .${P}-desk-workspace[data-desk="places"] .${P}-locations-directory:is([data-view="venues"],[data-view="other"])>.${P}-directory-head{padding:12px 12px 0}
 .${P}-desk-workspace[data-phone-navigation]>.${P}-desk-stage{margin:0;overflow:hidden}
 .${P}-desk-workspace[data-phone-navigation]>.${P}-desk-phone-return{flex:none;align-self:start;margin:0 12px 6px;padding:5px 10px;border:1px solid var(--border);border-radius:6px;background:var(--popover);color:inherit}
 .${P}-desk-workspace[data-desk="places"]:not([data-venue]):has(.${P}-locations-directory:not([data-view="desktop"]))>.${P}-desk-stage{padding:0;margin:0;overflow:hidden}
 .${P}-desk-workspace[data-desk="places"] .${P}-home[data-mobile="true"]>.${P}-room{display:flex;height:auto;padding:0 0 var(--villages-exploration-inset,0px)}
 .${P}-desk-workspace[data-desk="places"] .${P}-home[data-mobile="true"]>.${P}-explore-nav{display:flex}
}
${VENUE_MANAGE_STYLES}
${VENUE_DETAIL_STYLES}
`;
