export const agendaPaperStyles = `
dialog.villages-agenda-paper.villages-founding-dialog[data-headerless]{
 &{--ink:#244539;--muted:#4d6558;--fine:#c0bc99;--pine:#325c49;--gold:#a46b24;--paper:#fff9e9;--cream:#fffbf0;--serif:"village-letter-lora",Georgia,serif;--sans:"Segoe UI",system-ui,sans-serif;font:16px/1.3 var(--serif);color:var(--ink);font-synthesis:weight}
& *, &{box-sizing:border-box}
& button{background:transparent;padding:0;min-height:0;white-space:normal;font:inherit;color:inherit;border:none;cursor:pointer;min-width:0;box-shadow:none;text-transform:none;letter-spacing:normal}
& svg{display:inline-block;flex:none}
&{position:fixed;inset:0;margin:auto;max-width:none;max-height:none;overflow:visible;padding:0;border:0;width:fit-content;height:fit-content;background:none;box-shadow:none;min-height:0}
&::backdrop{background:rgba(12,27,26,.49)}
&.card::backdrop{background:rgba(18,30,32,.39)}
& .paper-x{flex:none;display:grid;place-items:center;width:44px;height:44px;background:transparent;color:var(--muted);border-radius:50%}
& .leaf{display:block;color:#72916a}
& .face{flex:none;display:block;position:relative;width:53px;height:53px;border-radius:50%;overflow:hidden;background:#cce2df;box-shadow:0 0 0 1px #92764255,0 0 0 3px #fffaf1}
& .grain{pointer-events:none;position:absolute;inset:0;background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22184%22%20height%3D%22184%22%3E%3Cfilter%20id%3D%22g%22%3E%3CfeTurbulence%20type%3D%22fractalNoise%22%20baseFrequency%3D%22.87%22%20numOctaves%3D%223%22%20stitchTiles%3D%22stitch%22%2F%3E%3C%2Ffilter%3E%3Cpath%20filter%3D%22url(%23g)%22%20opacity%3D%22.94%22%20d%3D%22M0%200h184v184H0z%22%2F%3E%3C%2Fsvg%3E");mix-blend-mode:multiply;opacity:.062;border-radius:inherit}
& .inv-card{width:min(410px,calc(100vw - 34px));position:relative;isolation:isolate;background:linear-gradient(118deg,#fffdf4,#fff9eb 65%,#f7efd9);border:1px solid #b6a783;border-radius:19px;padding:32px 31px 29px;box-shadow:0 2px 0 #f4eacc,0 4px 0 #7d775d,0 20px 52px #0f201c51,0 3px 6px #141e1e3d;}
& .inv-card::before{content:"";position:absolute;inset:7px;border:1px solid #c5b28c;border-radius:13px;pointer-events:none}
& .inv-card .leaf{position:absolute;top:-1px;right:3px;width:81px;transform:rotate(184deg);opacity:.88}
& .inv-head{display:flex;align-items:center;gap:19px;}
& .inv-head .face{width:75px;height:75px;box-shadow:0 0 0 3px #fffbef,0 0 0 4px #b9a06a;}
& .inv-head h2{margin:0 0 4px;font-size:28px;font-weight:600;letter-spacing:-.65px;line-height:1.22}
& .inv-head p{margin:0;font-size:16px;line-height:1.42;color:var(--muted)}
& .inv-heading{min-width:0}
& .inv-list{border-top:1px solid #b0b49a;margin:23px 0 24px;padding-top:17px;display:grid;gap:12px}
& .inv-list div{display:flex;align-items:center;gap:13px;line-height:1.4;font-size:17px}
& .inv-list svg{color:#53735b}
& .inv-list .visit-site{display:flex;gap:inherit;align-items:center;color:var(--pine);font:inherit;min-height:44px;margin:-9px -5px;padding:0 5px;border-radius:7px;text-align:left}
& .visit-site span{text-decoration:underline;text-decoration-color:#82977d;text-underline-offset:4px;text-decoration-thickness:1px;overflow-wrap:anywhere}
& .visit-site:is(:hover,:focus-visible){background:#e9ebd7}
& .visit-site .tail{margin-left:-7px}
& .inv-options{display:flex;align-items:center;gap:12px}
& .inv-options button{min-height:46px;flex:1;border-radius:9px;background:transparent;border:1px solid #8b9d83;font-size:16px;padding:8px 7px;white-space:nowrap}
& .inv-options button:last-child{color:#fffdf4;background:#375f4a;border-color:#375f4a;font-weight:600}
& .inv-options button.danger{background:#944836;border-color:#944836}
& .inv-options button.long{flex:1.55}
& .proposal-footer{border-top:1px solid var(--fine);padding-top:12px;gap:10px;justify-content:flex-end}
& .proposal-footer button{max-width:192px;min-height:44px}
& .proposal-footer button:only-child{max-width:none;flex:none;padding-inline:14px}
& .proposal-footer button[disabled], & .proposal button[disabled]{background:#d9dfcb;color:#66735b;border-color:#c2c6aa}
& .plan:has(.pick-hours){padding-right:25px}
& .pick-hours{position:absolute;right:8px;display:flex;color:var(--pine)}
& .pick-hours svg{width:14px;height:16px}
& .inv-card:has(.proposal){max-height:calc(100dvh - 28px);overflow:auto}
& .proposal .inv-heading{flex:1;overflow-wrap:anywhere}
& .proposal h2:focus{outline:none}
& .proposal-date{display:block;color:var(--muted);font:16px/1.4 var(--serif);position:relative;min-height:23px}
& .proposal-date input{font:inherit;position:absolute;inset:0;width:100%;height:100%;padding:0;min-width:0;opacity:0;cursor:pointer}
& .proposal-date input::-webkit-calendar-picker-indicator{opacity:0;position:absolute;inset:0;width:100%;height:100%;cursor:pointer}
& .proposal-date:focus-within input{opacity:1;background:#fffaf0!important;color:var(--ink)!important;color-scheme:light}
& .proposal .proposal-fields{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 10px;margin:17px 0 20px;padding-top:14px}
& .proposal-fields label{font:15px/1.3 var(--serif);color:var(--ink);display:grid;gap:4px;margin:0;min-width:0}
& .proposal-fields label:nth-child(n+3){grid-column:1/-1}
& .proposal-fields :is(input,select){min-width:0;width:100%;height:44px;border:1px solid #a7af8c!important;border-radius:7px;padding:4px 8px;background:#fffef7!important;box-shadow:none;color:var(--ink)!important;font:16px/1.2 var(--serif)!important;color-scheme:light}
& .proposal .inv-options button:last-child{flex:1.54}
@media(max-width:600px){& .proposal-footer button{font-size:14px}}
@media(max-width:360px),(max-height:625px){
 & .proposal .proposal-fields{gap:8px;margin:10px 0 13px;padding-top:10px}
 & .proposal-fields :is(input,select){font-size:14px!important;padding:4px}
 & .proposal .inv-options button{font-size:14px}
 & .proposal-footer button{font-size:13px}
 & .book-inside:has(.proposal-footer) .empty-day{height:auto;min-height:106px}
}
& .inv-card.another .inv-head h2{font-size:23px}
& .inv-card.another .inv-head p{font-size:15px}
& .wrap{padding:11px 12px 15px;background:linear-gradient(102deg,#426d57,#254d40 59%,#3c6753);border:1px solid #214332;border-radius:23px 19px 18px 22px;position:relative;box-shadow:0 3px 0 #193e31,0 6px 12px #0d231a45,0 19px 58px #10231955;}
& .wrap::before{position:absolute;content:"";inset:5px;border:1px dashed #c1c593b0;border-radius:18px 14px 13px 17px;pointer-events:none}
& .book{position:relative;isolation:isolate;width:min(952px,calc(100vw - 70px));border-radius:11px 9px 9px 11px;background:linear-gradient(104deg,#faf4df,#fffbef 19%,#fffcef 72%,#faf2df);box-shadow:inset 0 0 30px #bf9d5a0b,0 1px 0 #b7a673,0 2px 0 #fff8db,0 3px 0 #a89a6d,0 4px 0 #f5efd4,0 5px 0 #9c875e,0 6px 2px #1b311e45;overflow:visible;}
& .book-inside{max-height:calc(100dvh - 85px);padding:20px 32px 30px;scrollbar-width:thin;}
& .book-top{display:flex;align-items:center;gap:15px;position:relative;padding:0 0 17px}
& .book-top h1{color:var(--ink);font:600 36px/1.3 var(--serif);letter-spacing:-1.35px;margin:0}
& .book-top .leaf{width:85px}
& .book-top .month{margin-left:auto;color:var(--muted);font:400 24px/1.3 var(--serif)}
& .book-top .paper-x{margin-right:-10px;}
& .tab{height:57px;width:25px;align-self:flex-start;background:linear-gradient(90deg,#ad5f41,#c77a58 45%,#b86344);margin-top:-20px;clip-path:polygon(0 0,100% 0,100% 100%,50% 82%,0 100%);position:relative}
& .tab::after{content:"";position:absolute;inset:0 3px;border-inline:1px dashed #ffe8b179}
& .agenda-body{--notebook-hand:var(--serif);--planner-line:#c7c4a8;--planner-paper:transparent;--menu-selected:#38634d;--event-edge:#759682;--plan-ink:#624018;--plan-edge:#c28531;--plan-fill:#f8e4ae;font-size:16px;}
& .date-strip{padding:0 0 13px;margin:0;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;border-radius:0;border:0;border-bottom:1px solid #c4bd99;}
& .agenda-body .date-strip button{
 position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;border:0;border-radius:8px;min-height:65px;font:500 15px/1.25 var(--serif);color:var(--muted);padding:5px 0 6px;isolation:isolate}
& .date-strip button+button:before{content:"";position:absolute;left:-2px;height:34px;border-left:1px solid #d7d0b1}
& .date-strip button[aria-pressed=true]+button:before,& .date-strip button[aria-pressed=true]:before{display:none}
& .agenda-body .date-strip button span{font:600 23px/1.12 var(--serif)}
& .agenda-body .date-strip button[aria-pressed=true]{background:#3e6651;color:#fffaeb;box-shadow:inset 0 -2px 0 #2c473c32}
& .entry-copy{min-width:0;display:flex;flex-direction:column;gap:3px;align-items:start}
& .entry-who{display:flex;align-items:center;flex-wrap:wrap;column-gap:7px;font-size:17px;font-weight:600;letter-spacing:-.25px;}
& .entry-what{font-size:16px;line-height:1.35}
& .entry-place{font-size:14px;line-height:1.35;color:var(--muted)}
& .entry-tick{display:inline-flex;align-items:center;gap:3px;color:#704211;font:600 12.5px/1.3 var(--sans);letter-spacing:0}
@media(max-width:600px){
 & .wrap{padding:6px 6px 10px;border-radius:16px}
 & .wrap:before{inset:3px;border-radius:13px}
 & .book{width:calc(100vw - 34px);border-radius:10px}
 & .book-inside{padding:9px 13px 14px;max-height:calc(100dvh - 54px)}
 & .book-top{gap:9px;padding-bottom:9px;}
 & .tab{width:16px;height:43px;margin-top:-10px;}
 & .book-top h1{font-size:25px;letter-spacing:-.9px;}
 & .book-top .month{font-size:16px}
 & .book-top .leaf{display:none}
 & .book-top .paper-x{margin-right:-9px}
 & .date-strip{padding-bottom:9px;gap:1px;}
 & .agenda-body .date-strip button{min-height:49px;gap:1px;font-size:12.5px;padding-block:3px;border-radius:6px;}
 & .agenda-body .date-strip button span{font-size:18px}
 & .face{width:40px;height:40px}
 & .entry-copy{gap:2px}
 & .entry-what{font-size:14.5px;line-height:1.28}
 & .entry-who{font-size:15px;gap:6px}
 & .entry-tick{font-size:11px;gap:2px}
 & .entry-tick svg{width:13px;height:13px}
 & .entry-place{font-size:13px}
 & .inv-card{padding:27px 24px 24px}
 & .inv-head{gap:15px}
 & .inv-head h2{font-size:25px}
 & .inv-head p{font-size:15.5px}
 & .inv-head .face{width:62px;height:62px}
 & .inv-card .leaf{width:61px}
 & .inv-list div{font-size:16px;gap:10px;}
 & .inv-list{margin:20px 0 21px;gap:10px}
 & .inv-options{gap:9px}
 & .inv-options button{font-size:15px}
}
@media(max-width:365px){
 & .face{width:34px;height:34px}
 & .inv-card{padding:24px 20px}
 & .inv-head h2{font-size:22px}
 & .inv-head p{font-size:14px}
 & .inv-options button{font-size:14px}
 & .inv-list div{font-size:15px}
 & .book-top .month{font-size:14px;}
 & .book-top h1{font-size:21px}
}
& .book-top .leaf{width:76px}
& .filter{position:relative;z-index:5;margin-left:5px}
& .filter-trigger{display:flex;justify-content:center;align-items:center;gap:10px;background:#fcf8e9;min-height:42px;max-width:250px;border:1px solid #9faa8d;border-radius:8px;padding:5px 12px;color:#375a48;font-size:17px;line-height:1.2}
& .filter-trigger span.name{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
& .filter-trigger.on{background:#e6eddb;border-color:#9bad8b;}
& .filter-trigger.open{box-shadow:0 0 0 2px #47775c33;border-color:#39694e}
& .filter-trigger>svg:last-child{width:16px}
& .choices{position:absolute;left:0;top:calc(100% + 7px);padding:6px;min-width:210px;max-height:320px;background:linear-gradient(120deg,#fffdf4,#f9f3e0);border:1px solid #b4ae8d;border-radius:12px;box-shadow:0 6px 7px #352b100e,0 12px 30px #20291d40;display:flex;flex-direction:column;gap:2px;}
& .choices button{display:flex;align-items:center;width:100%;padding:6px 10px;min-height:46px;gap:12px;border-radius:6px;background:transparent;text-align:left;}
& .choices button .face,& .filter-trigger .face{width:29px;height:29px;box-shadow:0 0 0 1px #7f87696b}
& .filter-trigger .face{width:26px;height:26px}
& .choices button>svg:first-child{width:29px;color:#42674f}
& .choices button.active{background:#e3ebd9;font-weight:600}
& .choices button.active>svg:last-child{margin-left:auto}
& .choices hr{border:0;border-bottom:1px solid #d0c9a9;align-self:stretch;margin:3px 8px}

@media(max-width:600px){
 & .book-top{gap:7px}
 & .book-top .month{font-size:15px}
 & .filter{margin-left:3px}
 & .filter-trigger{font-size:14px;min-height:39px;padding:4px 7px;gap:5px;max-width:113px}
 & .filter-trigger>svg:first-child{display:none}
 & .filter-trigger>svg:last-child{width:14px}
 & .filter-trigger .face{width:23px;height:23px}
 & .choices{left:50%;transform:translateX(-50%);min-width:186px;max-height:300px}
 & .choices button{font-size:15px}
}
& .book-inside{padding-bottom:15px;overflow:visible;max-height:none}
& button:focus-visible{outline:2px solid #855407;outline-offset:-2px}
& .choices{max-height:none;overflow:visible}
& .leaves {display:grid;grid-template-columns:minmax(0,1fr);position:relative;margin:13px 0 8px;gap:42px}
& .leaves.both{grid-template-columns:repeat(2,minmax(0,1fr))}
& .both::before{content:'';position:absolute;inset:2px auto 2px 50%;width:1px;background:linear-gradient(#c4b88b77,#bbae81,#c4b88b77);box-shadow:0 0 8px #94793740}
& .portion{display:grid;grid-template-rows:repeat(var(--rows),var(--row-height,111px));align-items:center}
& .plan{display:grid;align-items:center;text-align:left;grid-template-columns:86px 51px minmax(0,1fr);gap:15px;height:100%;min-height:0;padding:7px 8px 7px 10px;background:none;border:0;border-bottom:1px solid #d3ccac;position:relative}
& .plan:last-child,& .plan:has(+[data-kind=agreed]){border-color:transparent}
& .plan:hover{background:#ebe5ce66}
& .plan[data-kind=agreed]{height:calc(100% - 8px);background:linear-gradient(105deg,#f5db9e,#faedc9);border:none;border-radius:7px;box-shadow:inset 4px 0 #b97925;color:#513613}
& .plan[data-kind=agreed] .entry-place{color:#76521e}
& .plan[data-kind=invitation]{border:1px dashed #618976;background:#eaf0df;border-radius:7px;height:calc(100% - 8px)}
& .plan[data-kind=invitation] .entry-tick{color:#34624c}
& .clock{display:grid;justify-items:start;gap:2px;font-size:16px;line-height:1.38;letter-spacing:-.35px;white-space:nowrap}
& .clock span{font-size:15px}
& .clock small{font-size:.79em}
& .entry-what,& .entry-place{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
& .entry-copy{gap:4px}
& .roomy .entry-what{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal;line-height:1.24}
& button{-webkit-tap-highlight-color:transparent}
& .page-turn{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding-top:12px;border-top:1px solid #c6bd97}
& .page-turn button{min-height:44px;display:flex;align-items:center;gap:8px;border-radius:8px;border:1px solid #a3a98c;padding:5px 15px;font-size:16px;line-height:1.3;background:#fdf9ed;color:#2a523f;justify-self:start}
& .page-turn button:not([disabled]):hover{background:#edf1e2}
& .page-turn button.later{justify-self:end}
& .page-turn button.later:not([disabled]){color:#fffbeb;background:#39644f;border-color:#39644f}
& .page-turn button.earlier svg{transform:rotate(180deg)}
& .page-turn button:disabled{opacity:.47;cursor:default}
& .folio{display:flex;align-items:center;gap:15px;color:#52664d;font:500 17px/1.25 "village-letter-lora",Georgia,serif;font-variant-numeric:tabular-nums;}
& .folio .leaf{width:40px;filter:saturate(.9);opacity:.89}
& .folio .leaf:first-child{transform:scaleX(-1)}
& .empty-day{height:180px;align-content:center}
& .inv-list p{margin:0;font-size:17px;line-height:1.45}
& .inv-head h2{font-size:24px}
& .inv-list small{font-size:13px}
@media(max-width:959px){
 & .book{width:min(570px,calc(100vw - 55px))}
 & .book-top .leaf{display:none}
 & .portion{--row-height:91px}
}
@media(min-width:960px) and (max-height:745px){& .portion{--row-height:101px}}
@media(max-width:600px){
 & .book-inside{padding:9px 13px 10px}
 & .book{width:calc(100vw - 34px)}
 & .filter-trigger{min-height:44px}
 & .leaves{margin:6px 0}
 & .portion{--row-height:clamp(81px,calc((100dvh - 250px) / var(--rows)),90px)}
 & .roomy .portion{--row-height:99px}
 /* Reserve the 44px action row, padding and rule in addition to page navigation. */
 & .book-inside:has(.proposal-footer) .portion{--row-height:clamp(81px,calc((100dvh - 250px - 57px) / var(--rows)),99px)}
 & .plan{padding:5px 5px 5px 6px;grid-template-columns:72px 40px minmax(0,1fr);gap:10px}
 & .plan[data-kind=agreed]{height:calc(100% - 5px)}
 & .entry-copy{gap:3px}
 & .clock{font-size:14px;gap:2px}
 & .clock span{font-size:13px}
 & .page-turn{padding-top:8px}
 & .page-turn button{min-height:44px;font-size:14px;gap:3px;padding:6px 9px}
 & .page-turn button svg{width:16px}
 & .folio{font-size:14px;gap:4px}
 & .folio .leaf{display:none}
 & .choices{max-height:none}
 & .inv-list p{font-size:16px}
 & .inv-list div{font-size:15px}
}
@media(max-width:375px){
 & .book-inside{padding-inline:10px}
 & .plan{grid-template-columns:63px 33px minmax(0,1fr);gap:8px}
 & .plan .face{width:33px;height:33px}
 & .clock{font-size:13px}
 & .clock span{font-size:12px}
 & .entry-who{gap:4px;font-size:14px}
 & .entry-what{font-size:14px}
 & .entry-tick{font-size:10px}
 & .entry-who .entry-tick svg{width:11px;height:11px}
 & .book-top{gap:5px}
 & .filter-trigger .face{display:none}
 & .filter-trigger{font-size:13px;gap:2px}
 & .book-top .month{font-size:13px;white-space:nowrap}
 & .book-top h1{font-size:21px}
 & .book-top .paper-x{margin-right:-11px}
 & .page-turn button{font-size:13px;padding-inline:6px}
 & .folio{font-size:13px}
}
& .entry-who{max-width:100%;line-height:1.22;row-gap:1px}
& .person-name{overflow-wrap:anywhere;text-wrap:balance}
& .plan[data-kind=agreed]{padding-block:2px}
& .plan[data-kind=agreed] .entry-copy{gap:3px}
& .choices{min-width:260px}
& .filter-trigger span.name{overflow:visible;white-space:normal;text-overflow:clip;line-height:1.1;text-wrap:balance}
& .inv-head h2{line-height:1.2;text-wrap:balance;letter-spacing:-.7px}
& .inv-head h2 span{display:inline-block;max-width:100%;overflow-wrap:anywhere}
& .inv-card .entry-tick{font-size:12px;gap:4px}
& .inv-card .entry-tick svg{width:15px;height:15px}
& .choices button{line-height:1.25}
@media(min-width:601px){
 & .filter-trigger span.name{line-height:1.32}
}
@media(min-width:601px) and (max-width:959px){
 & .filter-trigger .face{display:none}
 & .filter-trigger{font-size:16px;padding-inline:9px;gap:6px}
 & .book-top{gap:10px}
 & .book-top h1{font-size:30px}
 & .book-top .month{font-size:19px;white-space:nowrap}
}
@media(max-width:600px){
 & .choices{min-width:min(245px,calc(100vw - 86px))}
 & .filter-trigger .face{display:none}
 & .filter-trigger.on{padding-inline:6px}
 & .filter-trigger.on:has(.face){max-width:100px}
 & .book-top .month{white-space:nowrap}
 & .filter-trigger .name{font-size:14px}
 & .filter-trigger.on .name{font-weight:600}
 & .plan[data-kind=agreed] .entry-copy{gap:2px}
 & .entry-what{line-height:1.24}
 & .entry-place{line-height:1.2}
 & .entry-tick{gap:3px}
 & .entry-tick svg{width:13px;height:13px}
 & .inv-head h2{font-size:22px}
 & .inv-heading .entry-tick{margin-top:4px}
}
@media(max-width:375px){
 & .filter-trigger .name{font-size:13px}
 & .filter-trigger.on:has(.face){max-width:93px}
 & .inv-head h2{font-size:21px}
 & .entry-who{line-height:1.19}
}
@media(max-width:349px){
 & .plan{grid-template-columns:61px 31px minmax(0,1fr);gap:6px;padding-inline:6px 3px}
 & .plan .face{width:31px;height:31px}
 & .entry-tick:not(.shift){font-size:10.5px;gap:3px}
 & .filter-trigger.on:has(.face){max-width:90px;padding-inline:3px}
 & .inv-heading h2{font-size:19px}
 & .choices{min-width:231px}
 & .choices button{padding-inline:7px;gap:9px}
 & .inv-heading .entry-tick:not(.shift){font-size:12px}
}
& .filter-trigger .name,& .entry-who,& .choices button,& .inv-card{overflow-wrap:anywhere}
& .entry-tick.shift{background:#e3eee8;border:1px solid #b7d0c6;color:#23594d;border-radius:5px;padding:2px 6px;gap:4px}
& .entry-tick.shift svg{width:15px;height:15px}
& .empty-day{grid-column:1/-1;display:grid;justify-items:center;gap:16px;text-align:center;font-size:18px;padding:12px;color:#526953}
& .empty-day .leaf{width:84px}
& .face{display:grid;place-items:center;color:#244539;font:600 18px/1 var(--serif)}
& .face img{width:100%;height:100%;object-fit:cover}
& .choices{z-index:2;max-width:calc(100vw - 50px);max-height:none}
& .choices button{height:auto;white-space:normal}
& .plan[data-kind=cancelled]{filter:grayscale(.65)}
& [data-kind=cancelled] .clock{text-decoration:line-through}
& .page-turn button{width:auto}
& .book-inside{max-height:none}
& .paper-x{padding:0}
& .plan{width:100%;border-radius:0;box-shadow:none;white-space:normal}
& .plan .entry-copy{align-self:center}
& .filter-trigger,& .plan,& .page-turn button,& .choices button{font-family:var(--serif)}
& .plan .entry-tick{flex-shrink:0}
& .inv-options button{white-space:normal;line-height:1.16}
& .inv-options button:disabled{opacity:.6}
& .inv-list p,& .inv-head p{overflow-wrap:anywhere}
& .inv-card .discuss{display:block;margin:8px auto -10px;background:none;text-decoration:underline;font-size:14px}
& .filter-trigger{min-width:0}
& .filter{min-width:0}
& .book-top :is(h1,.month){flex:none}
& .book-top .month{margin-left:auto}
& .entry-who{color:inherit}
& .entry-what{overflow-wrap:anywhere}
& .plan .entry-what,& .entry-place{width:100%}
& .inv-card h2{color:inherit}
& .inv-heading{min-width:0}
& .choices .page-turn{padding:3px 0 0}
& .choices .page-turn button{width:auto;justify-content:center;padding:0}
& .choices .page-turn .leaf{display:none}
& .choices .folio{font-size:14px}
& .choices .page-turn button>svg{width:16px}
& .book-top .filter-trigger .name{overflow-wrap:anywhere}
& .book-top .filter-trigger .name:empty{display:none}
@media(max-width:600px){& .entry-tick.shift{padding:1px 4px}& .entry-tick.shift svg{width:13px;height:13px}}

& .date-strip .earlier svg {transform:rotate(180deg)}
& .choices .page-turn button {display:flex;align-items:center;min-width:40px;min-height:40px}
& .inv-card {max-height:calc(100dvh - 24px);overflow:auto}
& .plan .face img {max-width:none;max-height:none}
& .book:has(.choices){overflow:visible}
& .choices button{min-height:44px}
@media(max-width:345px){
 & .book-top{gap:4px}
 & .book-top .filter-trigger.on{min-width:85px;}
 & .book-top .filter-trigger.on .name{font-size:12px;letter-spacing:-.25px}
 & .book-top .month{white-space:normal;line-height:1.1;flex:0 1 auto;text-align:center}
 & .book-top .paper-x{width:36px}
 & .book-top .filter-trigger:not(.on) .name{white-space:nowrap}
 & .date-strip:has(:nth-child(8)) button{font-size:11px}
}
@media(max-height:530px){
 & .choices{top:0}
 & .empty-day{height:92px}
}
}
`;
