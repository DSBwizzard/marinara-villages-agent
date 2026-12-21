import { ELEMENT_TAG } from "../../shared/constants.js";

export const SIMULATION_STYLES = `
.${ELEMENT_TAG}-simulation-settings {
  max-width:44rem; padding-top:2px; color:var(--foreground); font:17px/1.4 var(--menu-font);
  & :is(p,h2){margin:0; padding:0}
  & .sim-intro{font:18px/1.5 var(--menu-font); text-wrap:pretty}
  & .sim-intro span+span{display:none}
  & .sim-group{border-top:1px solid var(--border); margin-top:24px;padding-top:22px}
  & h2, & label strong{display:block;font:600 21px/1.25 var(--menu-font); letter-spacing:-.22px;color:inherit}
  & .sim-choices{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:12px}
  & .sim-choices button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;
    min-height:70px;padding:8px 2px;border-radius:9px;border:1px solid var(--menu-field-border);background:var(--menu-field);color:inherit;font:18px/1.25 var(--menu-font)}
  & .sim-choices button:hover:enabled{border-color:var(--primary)}
  & .sim-choices strong{display:flex;justify-content:center;align-items:center;gap:6px;font-weight:600}
  & .sim-choices svg{flex:none}
  & .sim-choices button>span{font-size:15px;color:var(--muted-foreground)}
  & .sim-choices button[aria-pressed=true], & .sim-actions button{background:var(--primary);border:1px solid var(--primary);color:var(--primary-foreground)}
  & .sim-choices button[aria-pressed=true]>span{color:inherit}
  & .sim-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
  & label span{display:block;margin-top:3px;color:var(--muted-foreground);font-size:16px}
  & .sim-row input[type=number]{width:128px;min-height:46px;text-align:center;font:18px var(--menu-font);appearance:textfield}
  & input::-webkit-inner-spin-button{appearance:none}
  & .sim-card{border:1px solid var(--menu-field-border);background:var(--menu-field);border-radius:12px;padding:18px 20px;margin-top:20px;font-size:16px}
  & .sim-card .sim-row strong{font:600 18px/1.25 var(--menu-font);letter-spacing:-.22px}
  & .sim-meter{height:8px;overflow:hidden;background:color-mix(in srgb,var(--menu-selected) 62%,transparent);border-radius:8px;margin-top:12px}
  & .sim-meter div{height:100%;background:var(--primary);border-radius:inherit}
  & .sim-actions{margin-top:14px;font-size:16px}
  & .sim-actions button{flex:none;min-height:44px;border-radius:8px;padding:8px 16px;font:17px var(--menu-font)}
  @media(max-width:700px){
    padding-top:0;
    & .sim-intro{font-size:16px;line-height:1.45}
    & .sim-intro span:first-child{display:none}
    & .sim-intro span+span{display:inline}
    & .sim-group{margin-top:18px;padding-top:16px}
    & h2,& label strong{font-size:19px}
    & .sim-choices{gap:6px;margin-top:10px}
    & .sim-choices button{min-height:82px;gap:5px;font-size:15px;padding:8px 0}
    & .sim-choices strong{gap:3px}
    & .sim-choices button:first-child strong{display:block}
    & .sim-choices button:first-child svg{display:inline;vertical-align:middle;margin-right:3px}
    & .sim-choices button:first-child .sim-period{display:none}
    & .sim-choices svg{width:13px;height:15px}
    & .sim-choices button>span{font-size:14px}
    & .sim-period{display:block}
    & label span{margin-top:1px;font-size:15px}
    & .sim-row input[type=number]{width:94px;min-height:44px;font-size:17px}
    & .sim-card{margin-top:16px;padding:15px;font-size:15px}
    & .sim-card .sim-row{flex-wrap:wrap;gap:4px}
    & .sim-card .sim-row strong{font-size:17px}
    & .sim-meter{margin-top:10px}
    & .sim-actions{font-size:14px}
  }
  @media(max-width:370px){& .sim-choices{grid-template-columns:repeat(2,minmax(0,1fr))}& .sim-period{display:inline}}
}
`;
