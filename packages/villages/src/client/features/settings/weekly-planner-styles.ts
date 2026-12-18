import { ELEMENT_TAG as P } from "../../shared/constants.js";

export const PLANNER_STYLES = `
.${P}-desk-workspace[data-desk="settings"]:has(.${P}-weekly-debug){
 --menu-art-placement:center bottom/100% 100% no-repeat; grid-template:100% / 100%;
 &::before,&>.${P}-desk-header,&>.${P}-desk-phone-return{display:none}
 &>.${P}-desk-stage{grid-area:1/1/-1/-1;padding:0;margin:0;overflow:hidden}
 & .${P}-desk-document{height:100%;min-height:0}
}
.${P}-weekly-debug{
 --wp-light:#443851ed;--wp-tile:#42364fcc;--wp-select:#5e485e;--wp-btn:#bac29d;--wp-ink:#292839;--wp-border:#9c898c;--wp-dim:#d5c6be;--wp-gold:#f2c789;--wp-rose:#f4aeaf;
 height:100%;min-width:0;display:flex;flex-direction:column;container:weekly/size; font:17px/1.42 var(--menu-font);
}
[data-theme="day"] .${P}-weekly-debug{
 --wp-light:#edf4ecdf;--wp-tile:#ecf3edb8;--wp-select:#ccdfcc;--wp-btn:#375f4c;--wp-ink:#fbf7e5;--wp-border:#749384;--wp-dim:#46635a;--wp-gold:#956020;--wp-rose:#944757;--border:#45695849;
}
.${P}-weekly-debug{
 & :is(h1,h2,h3){margin:0;font:700 22px/1.18 var(--menu-font);letter-spacing:-.035em;color:inherit}
 & h1{font-size:37px}
 & h2{font-size:clamp(22px,2.3cqw,30px)}
 & :is(.wp-header,.wp-planner) :is(button,select){display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;color:inherit;background:none;border:0;font:inherit;padding:0;margin:0;box-shadow:none;text-align:left;letter-spacing:normal;min-width:0;line-height:1.35}
 & :is(.wp-header,.wp-planner) button:disabled{cursor:default;opacity:.6}
 & :is(.wp-header,.wp-planner) svg{flex:none;vertical-align:middle}
 & :is(.wp-header,.wp-planner) small{font-size:15px;color:var(--wp-dim);display:flex;align-items:center;gap:6px}
 & :is(.wp-header,.wp-planner) .wp-phone{display:none}
 & :is(.wp-header,.wp-between,.wp-row,.wp-brand,.wp-event-head,.wp-header nav,.wp-changes){display:flex;align-items:center;gap:12px;min-width:0}
 & :is(.wp-header,.wp-between,.wp-event-head){justify-content:space-between}
 & .wp-header{flex:none;height:clamp(64px,10cqh,84px);margin:0 32px;border-bottom:1px solid var(--border)}
 & .wp-brand{gap:20px}
 & .wp-header .wp-back{border-right:1px solid var(--border);border-radius:0;padding-right:20px;color:var(--wp-dim);font-size:16px}
 & .wp-header nav{height:100%;gap:28px;margin-right:7%}
 & .wp-header nav button{height:100%;border-radius:0;border-bottom:3px solid transparent;padding:3px 2px 0;font-size:18px}
 & .wp-header nav button[aria-current]{border-color:var(--wp-btn);font-weight:700}
 & .wp-body{flex:1;min-height:0;min-width:0;overflow:auto;padding:24px 32px clamp(20px,7cqh,60px)}
 & .wp-controls{max-width:1000px;margin:auto;display:flex;flex-direction:column;align-items:flex-start;gap:14px;overflow-wrap:anywhere}
 & .wp-controls>*{max-width:100%;margin:0}
 & .wp-controls>div,& .wp-controls>section{width:100%}
 & .wp-controls details{padding-block:8px}
 & .wp-controls summary{cursor:pointer;font-weight:bold}
 & .wp-controls :is(input,select,button){max-width:100%}
 & .wp-controls>select{min-width:min(220px,100%)}
 & .wp-planner{height:100%;display:flex;flex-direction:column;gap:22px;min-width:0}
 & .wp-planner .wp-button{padding:8px 15px;min-height:43px;border:1px solid var(--wp-border);border-radius:9px;background:var(--wp-tile);font-size:16px;white-space:nowrap}
 & .wp-planner select.wp-button{max-width:16cqw;text-overflow:ellipsis}
 & .wp-planner select option{color:var(--foreground);background:var(--popover)}
 & .wp-planner .wp-primary{background:var(--wp-btn);color:var(--wp-ink);font-weight:bold;border-color:var(--wp-btn)}
 & .wp-planner .wp-arrow{padding:0;min-height:38px;width:38px;border-color:var(--border)}
 & .wp-toolbar h2{margin-right:8px}
 & .wp-planner .wp-complete{color:inherit;background:var(--wp-select);border:1px solid var(--border);border-radius:22px;padding:4px 10px;font-size:14px}
 & .wp-calendar{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:10px}
 & .wp-calendar button{background:var(--wp-tile);flex-direction:column;padding:9px 0;gap:5px;border-radius:11px;border:1px solid var(--border)}
 & .wp-calendar button b{font-size:22px;line-height:1.18}
 & .wp-calendar button[aria-pressed=true]{background:var(--wp-btn);color:var(--wp-ink)}
 & .wp-viewers{min-height:0;flex:1;display:grid;grid-template-columns:minmax(335px,37.4%) minmax(0,1fr);grid-template-rows:minmax(0,1fr);gap:24px}
 & .wp-viewers[data-full=true]{grid-template-columns:100%}
 & .wp-viewers[data-full=true] .wp-event{display:none}
 & :is(.wp-paper,.wp-controls){border-radius:16px;padding:clamp(16px,1.8cqw,24px);background:var(--wp-light);border:1px solid var(--border);box-shadow:0 3px 12px #28433616}
 & .wp-paper{display:flex;flex-direction:column;gap:16px;min-height:0;min-width:0;overflow:hidden}
 & .wp-planner .wp-link{font-weight:bold;color:var(--wp-dim);font-size:16px;min-height:32px}
 & .wp-summary{font-size:15px;background:var(--wp-tile);padding:10px 13px;border-radius:10px;margin-bottom:10px;border:1px solid var(--border)}
 & .wp-summary summary{cursor:pointer;font-weight:bold}
 & .wp-summary dl{margin:6px 0}
 & .wp-summary dl div{display:flex;justify-content:space-between;border-top:1px solid var(--border);padding:3px 0}
 & .wp-summary dd{font-variant-numeric:tabular-nums;font-weight:bold;margin:0}
 & .wp-summary small{display:block;font-size:13px;line-height:1.4}
 & .wp-list,& .wp-read{min-height:0;overflow:auto;overscroll-behavior:contain;flex:1;overflow-wrap:anywhere}
 & .wp-list .wp-item{display:grid;width:100%;grid-template-columns:auto minmax(0,1fr) auto auto;gap:12px;min-height:78px;border:1px solid transparent;border-top-color:var(--border);padding:9px 11px;border-radius:0}
 & .wp-item:first-child,& .wp-item[aria-pressed=true]+.wp-item{border-top-color:transparent}
 & .wp-item[aria-pressed=true]{border:1px solid var(--wp-border);background:var(--wp-select);border-radius:10px}
 & .wp-item small{margin-top:3px}
 & .wp-item>small{white-space:nowrap}
 & .wp-icon{width:40px;height:40px;display:grid;place-items:center;background:var(--wp-tile);color:var(--wp-dim);border:1px solid var(--border);border-radius:50%}
 & .wp-event{overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere}
 & .wp-event-head{flex-wrap:wrap;border-bottom:1px solid var(--border);padding-bottom:18px}
 & .wp-event-head>.wp-row{gap:16px}
 & .wp-event-head small{display:block;margin-top:3px}
 & .wp-pair{display:flex;flex:none}
 & .wp-face{width:40px;height:40px;border-radius:50%;border:2px solid var(--wp-light);display:grid;place-items:center;overflow:hidden;background:var(--wp-select);position:relative;flex:none}
 & .wp-face img{width:100%;height:100%;object-fit:cover}
 & .wp-pair .wp-face{width:48px;height:48px}
 & .wp-pair>span+span{margin-left:-12px}
 & .wp-read{min-height:100px}
 & .wp-speech{display:flex;gap:14px;align-items:flex-start;margin-bottom:18px}
 & .wp-read p{white-space:pre-wrap;margin:5px 0 14px}
 & .wp-speech p{margin-bottom:0;font-size:18px}
 & .wp-excerpt{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
 & .wp-changes{border-top:1px solid var(--border);padding-top:13px;gap:18px;flex-wrap:wrap}
 & .wp-changes .wp-row{flex:1 1 235px;gap:8px}
 & .wp-changes svg[data-icon="sun"]{color:var(--wp-gold)}
 & .wp-changes [data-icon="heart"]{color:var(--wp-rose)}
 & .wp-changes span{margin-left:auto;white-space:nowrap}
 & .wp-changes span b{color:var(--wp-dim)}
 & :is(.wp-header,.wp-planner) button:hover:not(:disabled){filter:brightness(.94)}
 & :is(.wp-list,.wp-read):focus-visible{outline-offset:-2px}
}
@container weekly (width < 1060px){
 .${P}-weekly-debug{
 & .wp-header nav{margin:0;gap:16px}
 & .wp-planner .wp-complete{display:none}
 & .wp-viewers{gap:12px}
 & .wp-header{margin:0 18px}
 & .wp-body{padding:15px 18px 36px}
 & .wp-list .wp-item{gap:7px;padding-inline:6px;font-size:16px}
 & .wp-planner small{font-size:14px}
 }
}
@container village-desk (width < 800px){
 .${P}-desk-workspace[data-desk="settings"]:has(.${P}-weekly-debug){--menu-art-placement:62% bottom/auto 100% no-repeat;background-size:auto 100%;background-position:62% bottom;&::after{display:none}}
}
@container weekly (width < 800px){
 .${P}-weekly-debug{
 & :is(.wp-header,.wp-planner) .wp-wide{display:none}
 & :is(.wp-header,.wp-planner) .wp-phone{display:flex}
 & .wp-header.wp-header{margin:0;height:auto;display:block}
 & .wp-brand{height:61px;margin-inline:17px;gap:10px;border-bottom:1px solid var(--border)}
 & .wp-header .wp-back{border:none;padding:0;min-height:42px}
 & .wp-brand h1{font-size:27px}
 & .wp-brand small{margin-left:auto;font-size:14px}
 & .wp-header nav{height:45px;padding-inline:16px;justify-content:space-between;gap:6px}
 & .wp-header nav button{font-size:16px}
 & .wp-header .wp-brand small{white-space:nowrap}
 & .wp-body{padding:18px 17px clamp(18px,9.5cqh,84px)}
 & .wp-planner{gap:16px;font-size:16px}
 & .wp-viewers[data-detail=false] .wp-item[aria-pressed=true]{background:transparent;border-color:transparent}
 & .wp-viewers[data-detail=false] .wp-item+.wp-item{border-top-color:var(--border)}
 & .wp-toolbar .wp-row{width:100%}
 & .wp-toolbar h2{font-size:20px;margin-right:auto}
 & .wp-calendar{gap:5px}
 & .wp-calendar button{padding:7px 0;gap:4px;font-size:14px}
 & .wp-calendar button b{font-size:19px}
 & .wp-viewers{display:flex}
 & .wp-paper{width:100%;padding:13px;gap:10px}
 & .wp-paper h3{font-size:19px}
 & .wp-day select.wp-button{max-width:50%;padding:5px 8px;min-height:36px;font-size:14px}
 & .wp-viewers[data-detail=false] .wp-event,& .wp-viewers[data-detail=true] .wp-day{display:none}
 & .wp-viewers[data-detail=true] .wp-event{display:flex}
 & .wp-list .wp-item{min-height:72px;gap:8px}
 & .wp-speech p{font-size:16px}
 & .wp-icon{width:36px;height:36px}
 & .wp-action button.wp-primary{width:100%}
 & .wp-event-head{padding-bottom:10px}
 & .wp-event-head .wp-button{min-height:36px}
 & .wp-planner .wp-link{font-size:14px}
 & .wp-changes{font-size:14px}
 & .wp-read{min-height:128px}
 & .wp-planner:has([data-detail=true]) :is(.wp-toolbar,.wp-calendar,.wp-action){display:none}
 }
}
@container weekly (width < 385px){
 .${P}-weekly-debug{
 & .wp-header nav{padding-inline:9px}
 & .wp-header nav button{font-size:14px}
 & .wp-body{padding-inline:9px}
 & .wp-calendar{gap:3px}
 & .wp-calendar button{font-size:13px}
 & .wp-list .wp-item{gap:5px;padding-inline:3px;font-size:14px}
 & .wp-icon{width:30px;height:30px}
 & .wp-planner small{font-size:13px}
 & .wp-paper{padding:9px}
 }
}
@container weekly (height < 670px){
 .${P}-weekly-debug{
 & .wp-planner{gap:9px;min-height:360px}
 & .wp-body{padding-block:9px}
 & .wp-brand{height:43px}
 & .wp-header nav{height:41px}
 & .wp-calendar button{padding-block:4px;gap:1px}
 & .wp-paper{gap:6px;padding-block:10px}
 }
}
`;
