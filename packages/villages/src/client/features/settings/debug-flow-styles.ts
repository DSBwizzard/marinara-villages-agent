import { ELEMENT_TAG } from "../../shared/constants.js";
export const DEBUG_FLOW_STYLES = `.${ELEMENT_TAG}-weekly-debug .wp-body:is([data-page=Simulation],[data-page=Tools]) {
 display:grid;grid-template-columns:100%;grid-auto-rows:max-content; align-content:safe center;padding:34px 32px 125px;scrollbar-width:none;
}
.${ELEMENT_TAG}-weekly-debug .df{
 font:18px/1.4 var(--menu-font);color:var(--foreground);letter-spacing:normal;
 width:100%;max-width:852px; margin:0 auto; background:var(--wp-light);border:1px solid var(--border);border-radius:18px;
 box-shadow:0 4px 18px #214e3712; padding:32px 40px; --stroke:#45695844; --light:var(--wp-tile);
 & * {box-sizing:border-box}
 & h2, & h3, & p, & ul, & li {margin:0;padding:0;letter-spacing:normal}
 & h2{font:700 35px/1.2 var(--menu-font);letter-spacing:-1.1px}
 & h3{font:600 22px/1.28 var(--menu-font);letter-spacing:-.36px}
 & p, & time{font-size:17px;line-height:1.4;color:var(--wp-dim)}
 & b, & strong{font-weight:600;color:inherit}
 & button:where(:not(.extra *)), & input:where(:not(.extra *)), & select:where(:not(.extra *)){display:inline-flex;justify-content:center;align-items:center;cursor:pointer;color:inherit;background:none;gap:10px;padding:0;margin:0;box-shadow:none;min-width:0;min-height:0;border:0;border-radius:0;font:inherit;line-height:1.3;letter-spacing:normal}
 & svg{flex-shrink:0;vertical-align:middle}
 & .phone{display:none!important}
 & :is(.flowtitle,footer,.reading,.moment,.resume,.manualform,.toolbtns){display:flex;justify-content:space-between;align-items:center;gap:16px}
 & button:disabled {opacity:.55;cursor:default}
 & button:enabled:hover {filter:brightness(.94)}
 & .flowtitle{margin-bottom:28px}
 & .details{margin-block:20px;}
 & .detail + section, & .feed + .notice{margin-top:14px}
 & .notice{margin:16px 0;overflow-wrap:anywhere}
 & .flow-actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:16px}
 & .actionline + .actionline, & .more details + details{border-top:1px solid var(--stroke)}
 & summary{list-style:none;cursor:pointer}
 & summary::-webkit-details-marker{display:none}
 & details[open]>summary>svg{transform:rotate(90deg)}
 & .more details>div{margin-bottom:12px}
 & .more .actionline{padding-bottom:17px}
 & .feed li span{overflow-wrap:anywhere}
 & .feed time{white-space:nowrap}
 & .go{overflow-wrap:normal}
 & .more .extra{min-width:0;overflow-wrap:anywhere}
 & .actionline{cursor:pointer}
 & .actionline:focus-visible{outline:2px solid var(--wp-btn)}
 & .summary>div>span:last-child{overflow-wrap:anywhere}
 & .txt, & .go, & .option{overflow-wrap:anywhere}
 & .date, & .pace{display:inline-flex;align-items:center;gap:9px;font-size:18px;color:var(--wp-dim)}
 & section+section{margin-top:24px}
 & .choices{display:grid;gap:11px;margin-top:11px;grid-template-columns:repeat(3,minmax(0,1fr))}
 & .activity{grid-template-columns:repeat(4,minmax(0,1fr))}
 & :is(.choices button,input,select,.outline){border:1px solid var(--wp-border);border-radius:9px;background:var(--light);min-height:50px}
 & .option{flex-direction:column;gap:4px;min-height:54px;font-size:19px}
 & .option strong{display:inline-flex;align-items:center;gap:6px}
 & .option svg{stroke-width:2.6}
 & .activity .option{min-height:78px}
 & .option>span{font-size:16px;color:var(--wp-dim)}
 & .option[aria-pressed=true],& .go{color:var(--wp-ink);background:var(--wp-btn);border-color:var(--wp-btn)}
 & .option[aria-pressed=true]>span{color:inherit}
 & .hold{margin:23px 0;color:var(--foreground);font-size:18px;line-height:1.45;text-wrap:pretty}
 & .retry-note{font-size:18px;line-height:1.48;color:var(--foreground);margin:-8px 0 22px;text-wrap:pretty}
 & .resume p{margin-top:4px;max-width:395px;text-wrap:pretty}
 & .resume .go{flex-shrink:0}
 & .resume + .actionline:last-child{padding-bottom:0}
 &.complete footer .txt{font-size:17px}
 &.complete footer .txt:nth-child(2){gap:8px}
 & input, & select{width:130px;cursor:auto;appearance:textfield;text-align:center;padding:0 12px;font-size:20px;}
 & select{appearance:auto}
 & input::-webkit-inner-spin-button{appearance:none}
 & footer{border-top:1px solid var(--stroke);padding-top:24px}
 & .go,& .outline{font-size:19px;font-weight:600;min-height:54px;padding:12px 24px;border-radius:9px}
 & .go{min-width:222px}
 & .txt{color:var(--wp-btn);font-size:18px;min-height:42px;font-weight:600}
 & .txt svg{stroke-width:1.8}
 & .progress{padding-bottom:26px;border-bottom:1px solid var(--stroke)}
 & .moment{font-size:19px}
 & .moment>span, & .check{display:flex;align-items:center;gap:10px}
 & .moment strong{font-size:23px;line-height:1.2}
 & .track{margin:13px 0 12px;border-radius:10px;background:#c9dbcd;overflow:hidden;height:11px}
 & .track div{height:100%;border-radius:inherit;background:var(--wp-btn)}
 & .reading{font-size:17px;color:var(--wp-dim)}
 & .reading b,& .conclusion b{color:var(--foreground)}
 & .feed{padding:25px 0 16px}
 & .feed h3{margin-bottom:8px}
 & li{display:grid;align-items:center;gap:14px;grid-template-columns:auto 1fr auto;min-height:58px;line-height:1.35}
 & .round{width:40px;height:40px;display:grid;place-items:center;border:1px solid #648b7554;color:var(--wp-btn);background:var(--wp-select);border-radius:50%}
 & .resume{padding:27px 0;border-bottom:1px solid var(--stroke)}
 & .actionline{display:grid;justify-content:stretch;grid-template-columns:auto 1fr auto;gap:16px;align-items:center;text-align:left;width:100%;padding:22px 0}
 & .actionwords{display:grid;gap:4px}
 & .actionwords strong{font-size:20px}
 & .actionwords>span{font-size:17px;color:var(--wp-dim)}
 & .actionline .round{width:46px;height:46px}
 & .actionline+.actionline{border-top:1px solid var(--stroke);padding-bottom:0}
 & .actionline>svg{color:var(--wp-btn)}
 & .conclusion{display:flex;flex-direction:column;align-items:center;text-align:center}
 & .conclusion .check{font-weight:600;color:var(--wp-btn);margin:2px 0 12px;gap:8px}
 & .conclusion h2{font-size:40px;letter-spacing:-1.25px}
 & .conclusion h2+p{font-size:20px;margin-top:6px}
 & .summary{width:100%;display:grid;grid-template-columns:repeat(3,1fr);margin:32px 0 28px;}
 & .summary>div{display:flex;flex-direction:column;align-items:center}
 & .summary>div+div{border-left:1px solid var(--stroke)}
 & .summary .round{height:54px;width:54px}
 & .summary strong{font-size:36px;line-height:1.2;margin:9px 0 0}
 & .summary>div>span:last-child{font-size:18px}
 & .conclusion .go{margin:15px 0 30px;min-width:268px}
 &.complete footer{padding-top:17px;margin-bottom:-8px}
 & .what{font-size:18px;max-width:100%;margin:-10px 0 27px}
 & .toolbtns, & .manualform{justify-content:start;gap:12px;flex-wrap:wrap;margin-top:16px}
 & .toolbtns button{font-size:17px}
 & .manual,& .more{border-top:1px solid var(--stroke);margin-top:24px;padding-top:24px}
 & .manual p{margin-top:6px}
 & .detail{margin-top:-12px}
 & .manualform input{width:90px}
 & .manualform .go{min-width:160px;min-height:50px;font-size:18px}
 & .manual .txt{margin-top:12px;font-size:17px}
 & .more{padding:0;margin-top:15px}
 & .more .round{background:none;border:0;width:auto;height:auto}
 & .more .actionline{padding-top:17px}

 & .more strong{font-size:18px}
}
@container (max-width:760px){
.${ELEMENT_TAG}-weekly-debug .wp-body:is([data-page=Simulation],[data-page=Tools]){align-content:start;padding:19px 14px 60px}
.${ELEMENT_TAG}-weekly-debug .df{
 padding:22px 18px;font-size:16px;border-radius:15px;
 & .desk{display:none!important}
 & .phone{display:inline!important}
 & h2{font-size:28px;letter-spacing:-.85px}
 & h3{font-size:19px;letter-spacing:-.3px}
 & :is(p,time){font-size:15px}
 & .flowtitle{margin-bottom:21px;flex-direction:column;gap:4px;align-items:start}
 & .pace{font-size:16px}
 & .choices{margin-top:9px;gap:5px}
 & .option{font-size:16px;min-height:47px;gap:4px}
 & .option strong{gap:3px}
 & .option strong svg{width:14px;height:14px}
 & .activity{margin-inline:0}
 & .activity .option{min-height:82px;font-size:clamp(12px,3.9cqw,15px);letter-spacing:-.2px}
 & .activity .option:first-child strong{display:block}
 & .activity .option:first-child svg{margin-right:2px;vertical-align:middle}
 & .option>span{font-size:clamp(11px,3.6cqw,14px);line-height:1.3}
 & .option>span span{display:block}
 & section+section{margin-top:21px}
 & input{width:78px;min-height:45px;font-size:18px;padding:0 6px}
 & footer{padding-top:19px;flex-direction:column-reverse;gap:10px;margin-bottom:-6px}
 & .go{width:100%;min-height:50px;font-size:17px;padding:10px 14px;border-radius:8px;gap:8px}
 & .go svg{width:19px}
 & .txt{font-size:16px;min-height:40px}
 & .moment{font-size:16px;gap:5px}
 & .moment>span{gap:6px}
 & .moment svg{width:18px}
 & .moment strong{font-size:18px}
 & .track{height:9px;margin:10px 0}
 & .reading{font-size:14px;gap:4px}
 & .progress{padding-bottom:20px}
 & .feed{padding:20px 0 14px}
 & .feed h3{margin-bottom:6px}
 & .round{width:34px;height:34px}
 & li{font-size:16px;gap:8px;min-height:69px}
 & li time{font-size:14px}
 & li svg{width:19px}
 & .hold{font-size:16px;margin:16px 0}
 & .retry-note{font-size:16px;margin:-4px 0 20px}
 & .resume p{max-width:100%;margin-top:6px;font-size:15px}
 &.complete .summary{margin-block:20px}
 &.complete .conclusion .go{margin-bottom:18px}
 & .resume{display:block;padding:18px 0}
 & .resume .go{margin-top:14px}
 & .actionline{gap:10px;padding:18px 0}
 & .actionline .round{width:35px;height:35px}
 & .actionline .round svg{width:20px}
 & .actionline>svg{width:15px}
 & .actionwords strong{font-size:17px}
 & .actionwords>span{font-size:15px;line-height:1.35}
 & .conclusion .check{font-size:16px}
 & .conclusion h2{font-size:28px;letter-spacing:-1px}
 & .conclusion h2+p{font-size:17px}
 & .summary{margin:27px -8px 24px;width:calc(100% + 16px);grid-template-columns:1.15fr 1fr 1fr}
 & .summary .round{width:44px;height:44px}
 & .summary svg{width:23px}
 & .summary strong{font-size:30px}
 & .summary>div>span:last-child{font-size:clamp(12px,3.8cqw,15px)}
 & .conclusion .go{min-width:0;margin:15px 0 21px}
 &.complete footer{flex-direction:column;align-items:stretch;gap:0;padding-top:10px}
 &.complete footer .txt{justify-content:start;font-size:16px;min-height:39px}
 & .what{margin:-6px 0 21px;font-size:16px}
 & .toolbtns{display:grid;grid-template-columns:1fr;gap:8px}
 & .toolbtns button{font-size:16px;min-height:44px}
 & .manual, & .more{margin-top:18px;padding-top:18px}
 & .manualform{gap:7px;margin-top:11px;display:grid;grid-template-columns:60px 1fr auto}
 & .manualform input{width:100%}
 & .manualform select{width:100%;min-height:45px;padding:0 7px;font-size:16px}
 & .manualform .go{min-width:0;font-size:16px;min-height:45px}
 & .manual .txt{font-size:16px;margin-top:6px}
 & .more{padding-top:0;margin-top:8px}
 & .more .actionline{padding-block:15px}
 & .more strong{font-size:17px}
}
}
.${ELEMENT_TAG}-weekly-debug .wp-body[data-page=Tools] .wp-controls:empty{display:none}
@container weekly (max-width:365px){
  .${ELEMENT_TAG}-weekly-debug .df{
    padding-inline:12px;
    & .hold{margin:11px 0}
    & .activity .option strong{overflow-wrap:normal;gap:2px}
    & .activity .option svg{width:11px}
    & .go{font-size:15px;padding-inline:7px;gap:5px}
    & .summary>div>span:last-child{font-size:12px}
  }
}
`;
