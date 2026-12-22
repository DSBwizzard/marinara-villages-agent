/** Original starter maps, painted locally once per selected setting at the placement aspect ratio. */
export const starterMaps = [
  "Pastoral settlement",
  "Medieval kingdom",
  "Modern suburb",
  "Modern city",
  "Coastal village",
  "Science fiction colony",
] as const;
const maps = new Map<number, string>();
export function simpleFoundingMap(theme = 0): string {
  const cached = maps.get(theme);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = 1536;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Choose a map image to continue.");
  const pen = ctx;
  let seed = 1247 + theme;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const [grass, meadow, forest, sea, road, roof, roof2, wall] = [
    ["#baca8a", "#e6d88e", "#587f58", "#75b5b4", "#f3dbac", "#b95839", "#844331", "#fff0c2"],
    ["#aab97f", "#dcca85", "#446b55", "#7da9b4", "#e8d6ab", "#526782", "#3a455d", "#efdfc5"],
    ["#adc795", "#8cba81", "#3c795f", "#6daeb9", "#f9f3dc", "#995847", "#774335", "#fff5d4"],
    ["#c7c2af", "#96af85", "#477868", "#7097ae", "#f5f1e0", "#7286a2", "#41536a", "#dde4df"],
    ["#d4d699", "#b1cb92", "#4e856a", "#54a5ad", "#fbebbe", "#da6f44", "#994736", "#fff8db"],
    ["#484765", "#655579", "#9176a9", "#213857", "#86dfdf", "#b4c2eb", "#606890", "#eef6ff"],
  ][theme];
  const coast = theme === 4,
    urban = theme === 2 || theme === 3,
    space = theme === 5,
    castle = theme === 1;
  function shape(path: string, color: string, width = 0) {
    const p = new Path2D(path);
    if (width) {
      pen.strokeStyle = color;
      pen.lineWidth = width;
      pen.stroke(p);
    } else {
      pen.fillStyle = color;
      pen.fill(p);
    }
  }
  function oval(x: number, y: number, w: number, h: number, color: string) {
    pen.beginPath();
    pen.ellipse(x, y, w, h, 0, 0, 2 * Math.PI);
    pen.fillStyle = color;
    pen.fill();
  }
  function box(x: number, y: number, w: number, h: number, color: string) {
    pen.fillStyle = color;
    pen.fillRect(x, y, w, h);
  }
  pen.lineJoin = "round";
  pen.lineCap = "round";
  box(0, 0, 1536, 1024, grass);
  for (let i = 0; i < 80; i++) {
    pen.globalAlpha = 0.25;
    oval(rand() * 1536, rand() * 1024, rand() * 135 + 32, rand() * 65 + 22, meadow);
  }
  pen.globalAlpha = 1;
  const shore = coast
    ? "M1000 -60 Q1310 160 1090 340 T1170 660 Q1240 800 925 1070 L1600 1070 L1600 -60Z"
    : "M -50 146 C300 10 520 450 914 316 S1242 86 1588 181";
  shape(shore, road, coast ? 48 : 117);
  shape(shore, "#b0ded2", coast ? 19 : 91);
  shape(shore, sea, coast ? 0 : 76);
  if (coast) for (let i = 0; i < 80; i++) oval(1230 + rand() * 300, rand() * 1024, rand() * 21, 1.4, "#b2e2db");
  const center = coast ? 590 : 778;
  const roads = urban
    ? [
        ...Array.from({ length: 8 }, (_, i) => "M" + (94 + 195 * i) + " 0v1024"),
        ...Array.from({ length: 6 }, (_, i) => "M0 " + (71 + i * 177) + "h1536"),
      ]
    : [
        "M-40 825Q300 865 " + center + " 560 T1600 515",
        "M245 -55Q260 358 " + center + " 560 T890 1100",
        "M" + center + " 560Q433 494 260 1100",
        "M" + center + " 560Q1024 392 876 -40",
      ];
  if (space || castle) roads.push("M398 560a380 258 0 1 0 760 0a380 258 0 1 0 -760 0");
  for (const path of roads) shape(path, space ? "#313a57" : "#ab966f", urban ? 30 : 26);
  for (const path of roads) shape(path, road, urban ? 24 : 18);
  if (coast)
    for (const y of [429, 493, 652]) {
      box(1064, y, 218, 13, "#845b47");
      box(1064, y, 215, 8, "#ce9462");
    }
  function tree(x: number, y: number) {
    const size = 9 + rand() * 14;
    oval(x + 5, y, size, 6, "#25412f3b");
    box(x - 2, y - 14, 4, 15, roof2);
    oval(x, y - size, size * 0.77, size, forest);
    oval(x - 3, y - size * 1.29, size * 0.52, size * 0.6, space ? "#bb92d5" : "#80a560");
  }
  for (let j = 0; j < 31; j++) {
    const x = rand() * (coast ? 976 : 1516),
      y = rand() * 1040;
    for (let k = 0; k < 22; k++) {
      const u = x + rand() * 106,
        v = y + rand() * 90;
      if (pen.getImageData(Math.floor(u), Math.floor(v), 1, 1).data[1] === parseInt(grass.slice(3, 5), 16)) tree(u, v);
    }
  }
  function home(x: number, y: number, size: number, tall = false) {
    pen.save();
    pen.translate(x, y);
    pen.scale(size, size);
    const h = tall ? 60 + rand() * 60 : 22;
    oval(6, 2, 35, 9, "#43332c40");
    box(-22, -h, 44, h, wall);
    box(10, -h, 12, h, roof2);
    for (let i = 14; i < h; i += 13) for (const dx of [-17, -6, 5]) box(dx, -i, 5, 8, space ? "#6efbe4" : "#746054");
    if (tall || space) {
      box(-25, -h - 6, 50, 10, roof);
      box(-18, -h - 13, 26, 8, wall);
    } else {
      pen.translate(0, -h);
      shape("M-28 3L-12 -18H15L28 3Z", roof);
      shape("M0 3L15 -18L28 3Z", roof2);
      box(-15, -22, 5, 10, roof2);
    }
    pen.restore();
  }
  if (urban) {
    for (let j = 0; j < 5; j++)
      for (let i = 0; i < 7; i++) {
        const x = 153 + i * 195,
          y = 140 + j * 177;
        if (rand() < 0.12) {
          for (let k = 0; k < 11; k++) tree(x + rand() * 80, y + rand() * 50);
          continue;
        }
        for (const offset of [0, 70]) {
          home(x + offset, y, 0.88, theme === 3);
          home(x + offset, y + 74, 1, theme === 3 && rand() > 0.4);
        }
      }
  } else {
    const towns = [
      [260, 290],
      [482, 810],
      [center, 580],
      [690, 162],
      [205, 670],
      [coast ? 941 : 1230, 567],
      [coast ? 863 : 1302, 880],
    ];
    for (const [x, y] of towns) {
      oval(x, y, 107, 61, meadow);
      for (let n = 0; n < 8; n++) {
        const a = (n * Math.PI) / 4;
        home(x + 78 * Math.cos(a), y + 50 * Math.sin(a), 0.72 + rand() * 0.35);
      }
      home(x, y, 1.32);
    }
    if (castle) {
      box(698, 437, 160, 76, wall);
      for (const x of [690, 770, 850]) {
        box(x, 350, 36, 170, wall);
        shape("M" + (x - 6) + " 350l24 -48l24 48Z", roof);
        box(x + 14, 387, 9, 24, roof2);
      }
      box(760, 462, 34, 54, roof2);
    }
  }
  pen.strokeStyle = wall;
  pen.lineWidth = 4;
  pen.strokeRect(16, 16, 1504, 992);
  pen.translate(1440, 935);
  oval(0, 0, 48, 48, wall);
  oval(0, 0, 41, 41, roof2);
  shape("M0 -54L10 -10L38 0L10 9L0 38L-10 9L-38 0L-10 -10Z", wall);
  shape("M0 -54L10 -10L0 0Z", roof);
  const image = canvas.toDataURL("image/png");
  maps.set(theme, image);
  return image;
}
