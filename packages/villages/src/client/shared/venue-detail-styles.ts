import { ELEMENT_TAG as P } from "./constants.js";

// Live Venue and Location pages share a profile with the separate Founding editor.
const profile = `.${P}-workspace-content .${P}-venue-profile[data-venue-details]`;
const insetProfile = `.${P}-desk-workspace[data-venue="true"] ${profile}`;
const overview = profile + "[data-venue-overview]";
export const VENUE_DETAIL_STYLES = `
${profile}{
 --venue-ink:#f0dfbc;--venue-muted:#e0d2bb;--venue-accent:#b5bc98;--venue-line:#edd7ac50;--venue-tint:#dfcca215;
 --venue-action-ink:#292938;--venue-warning:#f6beaa;--venue-reading-width:min(100%,clamp(320px,42%,29.2rem));
 color:var(--venue-ink);padding:clamp(22px,3cqw,36px) clamp(24px,4cqw,48px);font:400 18px/1.45 var(--menu-font);
}
${profile}[data-storybook-daylight]{
 --foreground:#213e36;--venue-ink:#213e36;--venue-muted:#28473f;--venue-line:#416b5755;--venue-tint:#e7efdc66;
 --venue-accent:#416b57;--venue-action-ink:white;--venue-warning:#802e1d;--menu-field:#e7efdc99;--menu-field-border:#668d81;
}
${profile}::before{content:""}
${profile}[data-storybook-daylight]::before{background:linear-gradient(90deg,#b7d5e2f5,#b7d5e2df 32%,#b7d5e292 46%,transparent 70%)}
${profile} :is(.${P}-workspace-venue-header,.${P}-venue-sections,.${P}-venue-profile-body){width:var(--venue-reading-width);min-width:0}
${profile} .${P}-venue-navigation{margin-bottom:20px}
${profile} .${P}-venue-back{font-size:17px;color:inherit}
${profile} .${P}-workspace-venue-header{padding-bottom:10px}
${profile} .${P}-workspace-venue-header form{margin:0;min-width:0;width:100%}
.${P}-venue-profile:where([data-venue-details]) .${P}-workspace-venue-header h1 input{position:absolute;inset:0;font:inherit;letter-spacing:inherit;color:transparent;background:transparent;border:0;border-radius:0;padding:0;margin:0;min-width:0;height:100%;width:100%;outline:none}
.${P}-venue-profile:where([data-venue-details]) .${P}-workspace-venue-header h1 input:focus{color:inherit;box-shadow:0 2px var(--venue-accent)}
${profile} .${P}-workspace-venue-header form h1:has(input:focus)>span{visibility:hidden}
${profile} .${P}-storybook-heading{position:relative;min-height:44px;font-size:clamp(35px,3.6cqw,44px);line-height:1.2;padding:0;border:0;color:inherit}
${profile} .${P}-venue-sections{gap:clamp(14px,2.4cqw,30px);border-color:var(--venue-line)}
${profile} .${P}-venue-sections button{position:relative;min-height:52px;border:0;padding:0;color:inherit;font-size:19px}
${profile} .${P}-venue-sections button[aria-pressed=true]{font-weight:700;color:inherit}
${profile} .${P}-venue-sections button[aria-pressed=true]::after{content:"";position:absolute;inset:auto 0 0;height:3px;border-radius:3px;background:var(--venue-accent)}
${profile} .${P}-venue-profile-body{padding:0}
.${P}-project-form { display:grid; gap:12px; padding:16px; font-size:16px; line-height:1.4; }
.${P}-project-form :is(input:not([type=checkbox]),textarea){display:block; margin-top:4px; width:100%; min-width:0; border:1px solid var(--border); border-radius:6px; padding:.5rem; font:inherit; color:var(--foreground); background:var(--background); }
${profile} .${P}-venue-summary{font:400 20px/1.6 var(--menu-font)}
${profile} .${P}-venue-summary p{margin:24px 0 0;white-space:pre-line}
${profile} .${P}-venue-project { margin-top:20px; border-top:1px solid var(--venue-accent); padding-top:8px; }
${profile} .${P}-venue-project p { margin-top:8px; }
${profile} .${P}-venue-project > button { min-height:44px; padding:0; background:none; color:inherit; font:inherit; cursor:pointer; border:0; text-decoration:underline; text-underline-offset:4px; }
${profile} .villages-venue-actions{display:flex;align-items:center;margin-top:26px}
${profile} .villages-venue-actions button,${profile} .${P}-venue-zone-list .villages-people-actions button{
 display:inline-flex;gap:8px;align-items:center;justify-content:center;padding:0;min-height:44px;border:0;background:none;color:inherit;cursor:pointer;font:400 18px/1.3 var(--menu-font)
}
${profile} .villages-venue-actions .${P}-venue-primary{margin:0;min-width:166px;min-height:50px;padding:8px 16px;border-radius:9px;background:var(--venue-accent);color:var(--venue-action-ink);font-weight:700}
${profile} :is(.${P}-venue-zone-details,.${P}-venue-connections,.${P}-venue-profile-body>.villages-manage){margin-block-start:16px}
${profile} .${P}-venue-zone-list .villages-people-actions{justify-content:start;margin:14px 0 0;padding:0}
${profile} .${P}-venue-zone-picker{grid-template-columns:minmax(0,1fr);gap:0;max-width:none;margin:0}
${profile} .${P}-venue-zone-picker button{
 display:flex;flex-wrap:nowrap;gap:14px;align-items:center;text-align:left;font:inherit;min-height:86px;padding:14px 26px 14px 0;
 border:0;border-bottom:1px solid var(--venue-line);border-radius:0;background:none;color:inherit
}
${profile} .${P}-venue-zone-picker .${P}-venue-zone-thumb{
 display:grid;place-items:center;flex:none;min-width:0;width:84px;height:60px;overflow:hidden;border-radius:7px;
 background:var(--venue-tint);box-sizing:border-box;border:0;box-shadow:inset 0 0 0 1px var(--venue-line);color:inherit
}
${profile} .${P}-venue-zone-thumb img{width:100%;height:100%;object-fit:cover}
${profile} .${P}-venue-zone-thumb svg{width:23px;height:23px}
${profile} .${P}-venue-zone-caption{flex:1;min-width:0;display:grid;gap:4px;overflow-wrap:anywhere}
${profile} .${P}-venue-zone-caption>span{font:600 19px/1.35 var(--menu-font);color:inherit}
${profile} .${P}-venue-zone-caption small{color:var(--venue-muted);font:500 15px/1.35 system-ui}
${profile} .${P}-venue-zone-picker [data-restricted] small{color:var(--venue-warning)}
${profile} .${P}-venue-zone-chevron{right:4px;font-size:26px;line-height:1}
${profile} .villages-arrangement-summary .${P}-venue-zone-caption{display:flex;align-items:center;flex-wrap:nowrap;gap:8px}
${profile} .villages-arrangement-summary .${P}-venue-zone-caption>span{flex:0 1 auto}
${profile} .villages-arrangement-summary .${P}-venue-zone-thumb{width:52px;height:52px;border-radius:50%}
${profile} .villages-arrangement-summary .${P}-venue-zone-caption>small{font:inherit;color:inherit;padding:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${profile} .villages-roster-place{display:flex;align-items:center;gap:7px;min-height:52px;border-bottom:1px solid var(--venue-line);overflow-wrap:anywhere}
${profile} .villages-roster-place svg{flex:none;width:19px;height:19px}
${profile} .villages-venue-runners-row .${P}-venue-zone-thumb{display:none}
${profile} .villages-venue-runners-row .${P}-venue-zone-caption>span{font:inherit;flex:none}
${profile} .villages-venue-runners-row button:disabled{opacity:1;cursor:default}
${profile} .villages-venue-runners-row button:disabled .${P}-venue-zone-chevron{display:none}
${profile} .villages-manage-people .${P}-directory-grid{height:auto;max-height:none;grid-template-rows:none;grid-auto-rows:auto}
${profile} .villages-manage fieldset .${P}-directory-grid{grid-template-columns:repeat(2,minmax(0,144px))}
${profile} .villages-venue-roster .${P}-directory-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:0;padding:0}
${profile} .villages-venue-roster .${P}-directory-card{
 flex-flow:row;gap:13px;min-height:86px!important;padding:12px 4px 12px 0!important;justify-content:start;
 border:0;border-radius:0;background:none;box-shadow:none;color:inherit;width:100%;text-align:left;font:inherit
}
${profile} .villages-venue-roster .${P}-directory-card+.${P}-directory-card{border-top:1px solid var(--venue-line)}
${profile} .villages-venue-roster .${P}-directory-card::after{content:"";margin-left:auto;width:8px;height:8px;flex:none;border:solid currentColor;border-width:1.5px 1.5px 0 0;rotate:45deg}
${profile} .villages-venue-roster .${P}-avatar{width:55px;height:55px;border-radius:50%;overflow:hidden}
${profile} .villages-venue-roster .${P}-directory-card strong{font-weight:600}
${profile} .villages-venue-roster .${P}-directory-card .${P}-directory-text{min-width:0;white-space:normal}
${profile} .villages-profile-fallback svg{width:55%;height:55%}
${profile} button:focus-visible{outline:2px solid var(--venue-accent);outline-offset:1px}
@media(hover:hover){
 ${profile} :is(.${P}-venue-sections,.villages-venue-actions,.villages-people-actions) button:enabled:hover{text-decoration:underline;text-underline-offset:4px}
 ${profile} :is(.${P}-venue-zone-picker,.villages-venue-roster) button:enabled:hover{background-color:var(--venue-tint)}
}
/* Feather only the inset artwork and its tint. Keep text and controls sharp. */
${insetProfile}{
 background:transparent;
 --feather:clamp(20px,5cqw,72px);
 --edge-mask:linear-gradient(to right,transparent,black var(--feather),black calc(100% - var(--feather)),transparent),
  linear-gradient(to bottom,transparent,black var(--feather),black calc(100% - var(--feather)),transparent);
}
${insetProfile}::before,:where(.${P}-desk-workspace[data-venue="true"]) ${profile} .${P}-venue-photo{
 mask-image:var(--edge-mask);mask-composite:intersect;
}
@container village-desk (max-width:704px){
 .${P}-desk-workspace[data-desk="places"][data-venue="true"]>.${P}-desk-stage{padding:0;background:var(--background)}
 ${insetProfile}{--edge-mask:none}
}
@container (max-width:704px){
 ${profile}{
  --venue-reading-width:100%;--venue-art-height:min(62cqh,calc(100cqh - 264px));
  padding:10px 16px max(18px,calc(var(--venue-art-height) * .63));font-size:16px;
 }
 ${profile}::before{content:none}
 .${P}-desk-workspace[data-venue="true"] :is(.${P}-workspace-body,.${P}-workspace-content){height:100%}
 ${insetProfile}:not([data-venue-overview]){
  --venue-art-height:clamp(120px,calc(100cqh - 440px),51cqh);
  padding-bottom:calc(var(--venue-art-height) * .52)
 }
 ${insetProfile}:not([data-venue-overview])::before{content:"";z-index:-3;background:#302d47}
 ${insetProfile}:not([data-venue-overview])[data-storybook-daylight]::before{background:#b7d5e2}
 ${insetProfile}:not([data-venue-overview]) .${P}-venue-photo img{mask-image:var(--edge-mask);mask-composite:intersect}
 ${profile} .${P}-venue-photo{
  inset:auto 0 0;height:var(--venue-art-height);
  mask-image:linear-gradient(180deg,transparent,#0001 12%,#0003 26%,#0009 42%,#000e 59%,black 78%)
 }
 ${insetProfile}:not([data-venue-overview])[data-zone-profile] .${P}-venue-photo{
  mask-image:linear-gradient(180deg,transparent 8%,#0002 36%,#0005 49%,#000d 70%,black 84%)
 }
 ${profile} .${P}-venue-photo img{object-position:left bottom}
 ${profile} .${P}-venue-navigation{margin-bottom:14px}
 ${profile} .${P}-venue-back{font-size:16px}
 ${profile} .${P}-storybook-heading{font-size:clamp(27px,8.2cqw,32px)}
 ${profile} .${P}-workspace-venue-header{padding-bottom:8px}
 ${profile} .${P}-venue-sections{gap:0;flex-wrap:nowrap}
 ${profile} .${P}-venue-sections button{flex:1;min-height:47px;text-align:center;font-size:clamp(14px,4.4cqw,17px)}
 ${profile} .${P}-venue-sections button:nth-child(3){flex:1.5}
 ${profile} .${P}-venue-sections button[aria-pressed=true]::after{inset-inline:10%}
 ${profile} .${P}-venue-summary{font-size:17px}
 ${profile} .${P}-venue-summary p{margin-top:21px}
 ${profile} .villages-venue-actions{margin-top:23px}
 ${profile} .villages-venue-actions button,${profile} .${P}-venue-zone-list .villages-people-actions button{font-size:16px}
 ${profile} .villages-venue-actions .${P}-venue-primary{flex:1;min-width:0}
 ${profile} .${P}-venue-zone-picker button{gap:12px;padding-right:22px;min-height:0}
 ${profile} .${P}-venue-zone-picker .${P}-venue-zone-thumb{width:72px;height:56px}
 ${profile} .${P}-venue-zone-caption>span,${profile} .villages-venue-roster .${P}-directory-card strong{font-size:17px}
 ${profile} .${P}-venue-zone-caption small{font-size:13px}
 ${profile} .villages-arrangement-summary .${P}-venue-zone-thumb{width:44px;height:44px}
 ${profile} .villages-venue-runners-row button{min-height:60px}
 ${profile} .villages-roster-place{min-height:44px}
 ${profile} .villages-venue-roster .${P}-directory-card{min-height:76px!important}
 ${profile} .villages-venue-roster .${P}-directory-grid{--roster-row-height:76px;align-content:start}
 ${profile} .villages-venue-roster .${P}-directory-pagination{margin-top:6px;justify-content:center;gap:12px}
 ${profile} .villages-venue-roster .${P}-directory-pagination button{width:44px;min-height:44px;background:none;border:0;color:inherit;padding:0}
 ${profile} .villages-venue-roster .${P}-directory-pagination button span{display:grid;place-items:center;width:36px;height:36px;border:1px solid var(--venue-line);border-radius:50%;background:var(--background)}
 ${profile} .villages-venue-roster .${P}-avatar{width:47px;height:47px}
 ${overview}{
  --veil:38,33,52;--shadow:18,16,29;
  padding-bottom:12px;
  --cover:linear-gradient(109deg,rgba(var(--veil),.965),rgba(var(--veil),.87) 29%,rgba(var(--veil),.45) 54%,transparent 78%),
   linear-gradient(rgba(var(--veil),.21),rgba(var(--veil),.67) 22%,rgba(var(--veil),.64) 39%,transparent 66%);
 }
 ${overview}[data-storybook-daylight]{--veil:183,213,226;--shadow:230,245,251}
 ${overview}:has(.${P}-venue-zone-list){
  --cover:radial-gradient(ellipse 225px 110px at 96% 2%,rgba(var(--veil),.75),transparent),
   linear-gradient(96deg,rgba(var(--veil),.93),rgba(var(--veil),.86) 31%,rgba(var(--veil),.67) 51%,rgba(var(--veil),.21) 83%,transparent),
   linear-gradient(rgba(var(--veil),.18),rgba(var(--veil),.69) 23%,rgba(var(--veil),.34) 47%,rgba(var(--veil),.26) 83%,transparent);
 }
 ${overview}::before{content:"";background:var(--cover);z-index:-1}
 ${overview} .${P}-venue-photo{inset:0;height:100%;mask-image:var(--edge-mask,none)}
 ${overview} .${P}-venue-photo img{object-position:center}
 ${overview} :is(.${P}-venue-sections button,.${P}-venue-zone-chevron,.${P}-venue-summary p,.villages-arrangement-summary){text-shadow:0 1px 3px rgba(var(--shadow),.65)}
 ${overview} .${P}-venue-navigation button+button{display:inline-flex;gap:8px;align-items:center;font-size:15px}
 ${overview} .${P}-venue-zone-picker{align-content:start}
 ${overview} .${P}-venue-zone-picker button{min-height:80px;padding-block:6px}
 ${overview} .villages-zone-pages{
  display:flex;align-items:center;justify-content:center;gap:10px;margin-top:8px;
  font:500 15px/1.1 var(--menu-font);font-variant-numeric:tabular-nums;
  background:radial-gradient(ellipse 42% 100% at center,rgba(var(--veil),.65),transparent)
 }
 ${overview} .villages-zone-pages button{
  display:grid;place-items:center;width:44px;height:44px;padding:0;
  background:none;border:0;color:inherit;cursor:pointer;
 }
 ${overview} .villages-zone-pages button:disabled{opacity:.48;cursor:default}
 ${overview} .villages-zone-pages button span{
  display:grid;place-items:center;box-sizing:border-box;width:38px;height:38px;
  border:1px solid var(--venue-line);border-radius:50%;background:rgba(var(--veil),.82)
 }
}
@container (max-width:704px) and (max-height:690px){
 ${profile}{--venue-art-height:max(120px,calc(100cqh - 310px))}
}
`;
