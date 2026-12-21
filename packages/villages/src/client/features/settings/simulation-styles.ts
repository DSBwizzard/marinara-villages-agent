import { ELEMENT_TAG } from "../../shared/constants.js";

export const SIMULATION_STYLES = `
.${ELEMENT_TAG}-simulation-settings {
  max-width:max(44rem,748px); padding-top:2px; color:var(--foreground); font:17px/1.4 var(--menu-font);
  & :is(p,h2){margin:0; padding:0}
  & .sim-intro{font:18px/1.5 var(--menu-font); text-wrap:pretty}
  & .sim-group{border-top:1px solid var(--border); margin-top:24px;padding-top:22px}
  & h2{display:block;font:600 21px/1.25 var(--menu-font); letter-spacing:-.22px;color:inherit}
  & .sim-choices{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:12px}
  & .sim-choices button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;
    min-height:70px;padding:8px 2px;border-radius:9px;border:1px solid var(--menu-field-border);background:var(--menu-field);color:inherit;font:18px/1.25 var(--menu-font)}
  & .sim-choices button:hover:enabled{border-color:var(--primary)}
  & .sim-choices strong{display:flex;justify-content:center;align-items:center;gap:6px;font-weight:600}
  & .sim-choices svg{flex:none}
  & .sim-choices button>span{font-size:15px;color:var(--muted-foreground)}
  & .sim-choices button[aria-pressed=true]{background:var(--primary);border:1px solid var(--primary);color:var(--primary-foreground)}
  & .sim-choices button[aria-pressed=true]>span{color:inherit}
  @media(max-width:700px){
    padding-top:0;
    & .sim-intro{font-size:16px;line-height:1.45}
    & .sim-group{margin-top:18px;padding-top:16px}
    & h2{font-size:19px}
    & .sim-choices{gap:6px;margin-top:10px}
    & .sim-choices button{min-height:82px;gap:5px;font-size:15px;padding:8px 0}
    & .sim-choices strong{gap:3px}
    & .sim-choices svg{width:13px;height:15px}
    & .sim-choices button>span{font-size:14px}
    & .sim-period{display:block}
  }
  @media(max-width:370px){& .sim-choices{grid-template-columns:repeat(2,minmax(0,1fr))}& .sim-period{display:inline}}
}
`;
