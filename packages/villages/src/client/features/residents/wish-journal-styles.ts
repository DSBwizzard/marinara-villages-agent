export const WISH_JOURNAL_STYLES = `
.villages-wish-list h3{margin:0 0 4px;font-size:22px}
.villages-wish-list ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.villages-wish-list li{min-width:0;min-height:0;margin:0}
.villages-wish-list button.villages-wish-entry{width:100%;min-height:44px;padding:8px 10px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;text-align:left;background:var(--popover,#fff3dd);border:1px solid var(--border);border-radius:8px;box-shadow:none}
.villages-wish-entry[aria-pressed=true]{border-color:var(--primary);box-shadow:inset 3px 0 var(--primary)}
.villages-wish-entry-title{min-width:0;min-height:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;line-height:1.35}
.villages-wish-entry-arrow{grid-column:2;grid-row:1/3;align-self:center;font:20px/1 sans-serif;color:var(--muted-foreground)}
.villages-wish-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;font-size:12px;line-height:1.3;color:var(--muted-foreground)}
.villages-wish-entry .villages-wish-meta{grid-column:1}
.villages-wish-status{display:inline-block;border:1px solid var(--border);border-radius:20px;padding:1px 8px;white-space:nowrap;font-size:13px;color:var(--foreground)}
.villages-wish-detail{min-width:0;min-height:0;display:grid;gap:10px}
.villages-wish-detail header{display:grid;gap:6px}
.villages-wish-detail header h3{font-size:20px;line-height:1.3;margin:0;overflow-wrap:anywhere}
.villages-wish-detail :is(p,blockquote){margin:0;overflow-wrap:anywhere;line-height:1.55}
.villages-wish-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;scroll-margin-top:64px}
.villages-wish-actions button{min-height:44px;height:44px;padding:5px 10px}
.villages-wish-tabs{display:flex;flex-wrap:wrap;align-content:start;gap:4px;border-bottom:1px solid var(--border);padding-bottom:4px}
.villages-wish-tabs button{flex:1 0 auto;min-height:44px;padding:4px 8px;font-size:14px;line-height:1.2;border-radius:6px 6px 0 0;box-shadow:none;white-space:nowrap}
.villages-wish-tabs button[aria-selected=true]{background:var(--menu-selection-fill,#995963);color:var(--menu-selected-ink,#fff0d5);border-color:var(--menu-selected-border,#b97980);box-shadow:inset 0 -3px var(--menu-tab-line,#d29399);font-weight:700}
.villages-wish-section{min-width:0;display:block}
.villages-wish-section h4{font-size:19px;margin:0 0 8px;line-height:1.3}
.villages-wish-section p+h4{margin-top:16px}
.villages-wish-section strong+p{margin-top:8px}
.villages-wish-recollection{margin-top:14px;border-top:1px solid var(--border);overflow-wrap:anywhere}
.villages-wish-recollection summary{cursor:pointer;padding:12px 8px;min-height:44px;font-weight:600}
.villages-wish-recollection[open] summary{margin-bottom:14px}
.villages-wish-recollection summary:focus-visible{outline:2px solid var(--primary);outline-offset:-2px}
.villages-wish-section .villages-wish-recollection p{font-size:0.94em;margin:0 0 8px}
.villages-wish-section blockquote{margin:0;padding:8px 12px;border-left:3px solid var(--border);background:#b9925409;white-space:pre-wrap}
.villages-wish-section ul{list-style:none;margin:0;padding:0}
.villages-wish-section li{margin:0 0 16px}
.villages-wish-timeline{list-style:none;padding:0;margin:0}
.villages-wish-timeline li{min-width:0;margin:0 0 18px;padding:0 0 0 10px;border-left:2px solid var(--border)}
.villages-wish-event{margin-bottom:5px}
.villages-wish-event strong{display:block}
.villages-wish-journal time{font-size:13px;color:var(--muted-foreground)}
.villages-wish-pagination{min-width:0;display:flex;align-items:center;justify-content:space-between;gap:8px;height:44px;border-top:1px solid var(--border);padding-top:0}
.villages-wish-pagination button{min-height:40px;height:40px;min-width:44px;padding:3px 10px}
.villages-wish-pagination span{font-size:14px;white-space:nowrap}
`;
