import { ELEMENT_TAG as P } from "../../shared/constants.js";
import { STORYBOOK_VILLAGER_CARD } from "../../shared/storybook-colors.js";

export const LOCATIONS_DIRECTORY_STYLES = `
.${P}-locations-directory{display:flex;flex-direction:column;width:100%;height:100%;min-width:0;min-height:0;color:inherit;font:inherit}
.${P}-locations-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 8px 20px 0;scrollbar-gutter:stable}
.${P}-locations-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 12px}
.${P}-locations-header .${P}-storybook-heading{font-size:clamp(32px,4.5cqw,56px)}
.${P}-locations-directory button,.${P}-locations-directory input,.${P}-locations-directory select{font:inherit;min-height:44px;color:inherit}
.${P}-locations-directory input,.${P}-locations-directory select{background:var(--menu-field,var(--popover));border:1px solid var(--menu-field-border,var(--border));border-radius:8px;padding:9px 12px;min-width:0;max-width:100%}
.${P}-locations-directory button{cursor:pointer}
.${P}-locations-directory button:disabled{cursor:default;opacity:.55}
.${P}-locations-directory .${P}-locations-map{display:flex;align-items:center;gap:8px;background:transparent;border:1px solid var(--menu-field-border,var(--border));border-radius:8px;padding:6px 14px}
.${P}-locations-map svg{width:22px;height:22px}
.${P}-locations-map-filter{display:block;margin:0 0 20px;max-width:100%}
.${P}-locations-map-filter select{max-width:min(100%,30rem)}
.${P}-locations-toolbar{display:flex;align-items:center;gap:8px;margin:0 0 14px}
.${P}-locations-toolbar>button,.${P}-locations-pagination>button{background:transparent;border:1px solid var(--menu-field-border,var(--border));border-radius:7px;padding:6px 10px}
.${P}-locations-search{display:block;position:relative;flex:1;min-width:0}
.${P}-locations-pagination{flex-wrap:wrap}
.${P}-locations-pagination>div{margin-left:auto}
.${P}-locations-search input{width:100%;padding-left:46px}
.${P}-locations-search svg{position:absolute;left:14px;top:50%;transform:translateY(-50%);width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;pointer-events:none}
.${P}-locations-filters{display:flex;border-bottom:1px solid var(--border);margin:0 0 20px;gap:12px}
.${P}-locations-filters button{display:flex;align-items:center;justify-content:center;gap:8px;min-width:0;flex:1;padding:8px 10px;border:0;border-bottom:3px solid transparent;border-radius:0;background:transparent;color:inherit}
.${P}-locations-filters button[aria-pressed="true"]{border-bottom-color:var(--menu-sage,var(--foreground));background:var(--menu-field,var(--secondary));font-weight:600}
.${P}-locations-filters small{color:var(--muted-foreground);font-size:.85em}
.${P}-locations-discover{padding:14px 16px;margin:0 0 22px;background:var(--menu-selected,var(--secondary));border-radius:10px;display:flex;align-items:center;gap:18px}
.${P}-locations-discover>label{font-weight:600;flex:none}
.${P}-locations-discover>div{display:flex;flex:1;gap:10px;min-width:0}
.${P}-locations-discover input{width:100%;flex:1}
.${P}-locations-discover button{flex:none;padding:8px 24px;background:var(--primary);color:var(--primary-foreground);border:1px solid var(--menu-control-border,var(--border));border-radius:7px}
.${P}-locations-group{margin-bottom:26px}
.${P}-locations-group>header{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 6px}
.${P}-locations-group h2{font-size:26px;line-height:1.2;margin:0}
.${P}-locations-group>header>small{color:var(--muted-foreground)}
.${P}-locations-group ul{list-style:none;padding:0;margin:0}
.${P}-locations-group li{margin:0;padding:0;border-bottom:1px solid var(--border)}
.${P}-locations-group li>button{display:grid;grid-template-columns:30px minmax(0,1fr) auto 20px;align-items:center;gap:16px;width:100%;min-height:64px;padding:10px 12px;border:0;border-radius:5px;background:transparent;color:inherit;text-align:left}
.${P}-locations-group li>button:hover:not(:disabled){background:var(--menu-field,var(--secondary))}
.${P}-locations-group li>button>svg{width:26px;height:26px}
.${P}-location-caption{display:flex;align-items:baseline;flex-wrap:wrap;gap:3px 24px;min-width:0;overflow-wrap:anywhere}
.${P}-location-caption strong{font-weight:600;font-size:20px}
.${P}-location-caption>small{font-size:15px;color:var(--muted-foreground)}
.${P}-location-status{display:flex;align-items:center;gap:8px;color:var(--muted-foreground);font-size:15px}
.${P}-location-chevron{font-size:28px;line-height:1}
.${P}-locations-pagination{display:flex;flex:none;align-items:center;justify-content:space-between;gap:10px;padding:10px 8px 8px 0;border-top:1px solid var(--border);font-size:16px}
.${P}-locations-pagination>div{display:flex;gap:8px}
.${P}-locations-pagination button{padding:6px 16px;min-height:44px;border:1px solid var(--menu-field-border,var(--border));border-radius:7px;background:var(--secondary);color:inherit}
.${P}-locations-pagination button:last-child{background:var(--primary);color:var(--primary-foreground)}
@container village-desk (max-width:1000px){.${P}-locations-discover{flex-direction:column;align-items:stretch;gap:8px}}
@container village-desk (max-width:700px){
 .${P}-locations-header{margin-bottom:10px}.${P}-locations-header .${P}-storybook-heading{font-size:32px}
 .${P}-locations-header .${P}-directory-flourish{display:none}
 .${P}-locations-map-filter{margin-bottom:12px}.${P}-locations-map-filter select{font-size:16px;min-height:40px}
 .${P}-locations-filters{gap:2px;margin-bottom:14px}.${P}-locations-filters button{flex-wrap:wrap;column-gap:6px;padding:6px 3px;font-size:15px;line-height:1.2}
 .${P}-locations-discover{padding:10px 12px;margin-bottom:16px;gap:6px;font-size:16px}
 .${P}-locations-discover>div{gap:6px}.${P}-locations-discover button{padding-inline:12px}
 .${P}-locations-group h2{font-size:23px}
 .${P}-locations-group li>button{grid-template-columns:25px minmax(0,1fr) auto 12px;gap:9px;padding:10px 4px}
 .${P}-location-caption{display:block}.${P}-location-caption strong{display:block;font-size:17px;line-height:1.3}.${P}-location-caption>small{display:block;font-size:13px;margin-top:3px}
 .${P}-location-status{font-size:12px;max-width:6rem;overflow-wrap:anywhere}
 .${P}-locations-pagination{font-size:13px;gap:5px;padding-top:8px}.${P}-locations-pagination>div{gap:5px}.${P}-locations-pagination button{padding-inline:10px;font-size:14px}
}
.${P}-locations-directory:not([data-view="desktop"]) .${P}-locations-scroll{padding:12px;scrollbar-gutter:auto}
.${P}-locations-directory[data-view="venues"] .${P}-locations-scroll{container-type:size;padding-block:0 8px}
.${P}-locations-directory:not([data-view="desktop"])>.${P}-directory-head{margin-bottom:8px}
.${P}-locations-phone-tabs{display:flex;flex:none;margin:0 16px 12px;border-bottom:1px solid var(--border)}
.${P}-locations-phone-tabs button{position:relative;flex:1;min-width:0;padding:4px 6px 7px;border:0;border-radius:0;background:transparent;font-size:18px;overflow-wrap:anywhere}
.${P}-locations-phone-tabs button[aria-pressed="true"]{font-weight:600}
.${P}-locations-phone-tabs button[aria-pressed="true"]::after{content:"";position:absolute;inset-inline:11%;bottom:-1px;height:3px;background:var(--menu-selected-ink,var(--menu-tab-line))}
.${P}-locations-directory .${P}-locations-phone-explore{display:flex;flex:none;align-items:center;justify-content:space-between;gap:8px;margin:0 12px;padding:7px 12px;border:1px solid var(--menu-field-border,var(--border));border-radius:7px;background:var(--primary);color:var(--primary-foreground);text-align:start}
.${P}-locations-phone-header{display:flex;align-items:center;gap:8px;flex:none;min-height:56px;padding:6px 12px;background:var(--explore-chrome,var(--popover));border-bottom:1px solid var(--border)}
.${P}-locations-phone-header h1{flex:1;min-width:0;margin:0;font:600 clamp(20px,6cqw,26px)/1.2 var(--menu-font,Georgia,serif);overflow-wrap:anywhere}
.${P}-locations-phone-header button,.${P}-locations-directory .${P}-locations-scene-return{border:1px solid var(--border);border-radius:6px;background:var(--popover);font:inherit;color:inherit;padding:5px 10px}
.${P}-locations-phone-header .${P}-locations-back{flex:none;width:44px;border:0;background:transparent;padding:0}
.${P}-locations-directory:not([data-view="desktop"]) .${P}-locations-group{margin:0 0 12px}
.${P}-locations-directory[data-view="venues"] .${P}-locations-group[data-tiles]{
  --venue-caption-size:clamp(15px,4.4cqw,18px);
  --venue-caption-height:calc(2.4 * var(--venue-caption-size) + 14px);
  --venue-art-height:min(calc(25cqw - 3.5px),max(42px,calc(50cqh - 108px)));
  --venue-row-height:calc(var(--venue-art-height) + var(--venue-caption-height) + 2px);
  margin-bottom:8px;
}
.${P}-locations-directory[data-view="other"] .${P}-locations-group ul{display:grid;gap:6px}
.${P}-locations-directory[data-view="other"] .${P}-locations-group li{border:0}
.${P}-locations-directory[data-view="other"] .${P}-locations-group li>button{grid-template-columns:minmax(0,1fr) auto 14px;min-height:48px;padding:6px 12px;border:1px solid var(--border);border-radius:7px;background:var(--popover)}
.${P}-locations-directory[data-view="other"] .${P}-locations-group li>button:hover:not(:disabled){background:var(--menu-field,var(--secondary))}
.${P}-locations-directory[data-view="other"] .${P}-locations-group li>button>svg{display:none}
.${P}-locations-group[data-tiles]>header{margin-bottom:9px}
.${P}-locations-group[data-tiles] h2{font-size:clamp(19px,5.5cqw,23px);overflow-wrap:anywhere}
/* Keep two rows of space when the last page has only one row. */
.${P}-locations-group[data-tiles] ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(2,minmax(var(--venue-row-height),max-content));gap:10px;block-size:calc(2 * var(--venue-row-height) + 10px);overflow-y:auto}
.${P}-locations-group[data-tiles] ul[hidden]{display:none}
.${P}-locations-group[data-tiles] li{display:flex;min-width:0;border:0}
.${P}-locations-group[data-tiles] li>button{display:flex;flex-direction:column;width:100%;gap:0;overflow:hidden;padding:0;margin:0;border:1px solid var(--menu-card-line,var(--border));border-radius:8px;background:var(--menu-card,var(--popover));text-align:center}
.${P}-desk-workspace[data-theme="night"] .${P}-locations-group[data-tiles] li>button{background:${STORYBOOK_VILLAGER_CARD}}
.${P}-locations-tile-art{display:grid;position:relative;place-items:center;flex:none;width:100%;height:var(--venue-art-height);overflow:hidden;background:var(--muted);color:var(--muted-foreground)}
.${P}-desk-workspace[data-theme="night"] .${P}-locations-tile-art{background:transparent;color:inherit}
.${P}-locations-tile-art>img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:cover}
.${P}-locations-tile-art>svg{width:30px;height:30px}
.${P}-locations-group[data-tiles] li>button>strong{display:grid;place-content:center;flex:1;width:100%;min-height:var(--venue-caption-height);padding:7px;font-size:var(--venue-caption-size);line-height:1.2;font-weight:600;overflow-wrap:anywhere}
.${P}-locations-directory .${P}-locations-scene-return{flex:none;align-self:start;margin:0 12px 6px}
.${P}-locations-directory:not([data-view="desktop"]) .${P}-locations-pagination{justify-content:center;padding:0;border-top:0}
.${P}-locations-directory:not([data-view="desktop"]) .${P}-locations-pagination>div{margin:0;gap:14px}
.${P}-locations-directory:not([data-view="desktop"]) .${P}-locations-pagination button{display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;background:transparent;color:inherit;font-size:20px;line-height:1}
.${P}-locations-directory:not([data-view="desktop"]) .${P}-locations-pagination button>span{display:grid;place-items:center;width:42px;height:32px;border:1px solid var(--menu-field-border,var(--border));border-radius:6px;background:var(--secondary)}
`;
