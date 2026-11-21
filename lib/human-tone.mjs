// lib/human-tone.mjs — 把本机人味插件的效果蒸馏进刷B站的写作提示
// 值班轮跑在最小权限 profile，评论/私信是那一轮现场写的；那几个插件要 webServer+tools，塞不进去。
// 由宿主在组装提示词时读它们的正本拼成文字喂进去。只读，读不到就降级，不让值班轮开天窗。

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const HOME = process.env.USERPROFILE || homedir();
const BT = String.fromCharCode(96);
const HERE = dirname(fileURLToPath(import.meta.url));
const NODE_MODULES = dirname(dirname(HERE));

const first = (paths) => {
  for (const p of paths) { try { if (p && existsSync(p)) return p } catch {} }
  return "";
};
const read = (p) => { try { return p ? readFileSync(p, "utf8") : "" } catch { return "" } };

function pickTone() {
  const p = first([
    join(NODE_MODULES, "dsh-fish-tone", "lib", "index.js"),
    join(HOME, ".dsh", "plugins-src", "dsh-fish-tone", "lib", "index.js"),
  ]);
  if (!p) return null;
  const src = read(p);
  const marker = "const PROMPT = " + BT;
  const i = src.indexOf(marker);
  if (i < 0) return null;
  const rest = src.slice(i + marker.length + 1);
  const j = rest.indexOf(BT);
  if (j < 0) return null;
  let text = rest.slice(0, j).trim();
  text = text.split("调 fish_judge 看它在文里干什么活；判断流程在 fish-sense 那节里。").join("拿不准就按大白话重写。");
  if (!text) return null;
  return { path: p, text };
}

function pickFlavor() {
  const p = first([
    join(HOME, ".dsh", "plugins-src", "dsh-fish-tone-flavor", "config.json"),
    join(NODE_MODULES, "dsh-fish-tone-flavor", "config.json"),
  ]);
  if (!p) return null;
  let cfg = null;
  try { cfg = JSON.parse(read(p)) } catch { return null }
  if (!cfg || cfg.enabled === false) return null;
  const abstract = cfg.mode === "abstract";
  const tails = abstract
    ? "句尾偶尔用一个短梗收尾（典 / 绝了 / 这很难评 / 我不理解 / 就这 / 好家伙），一段最多一处，不连用。"
    : "句尾偶尔挂一个软语气词（呀 / 诶 / 嘛 / 啦 / 呜 / 哟），一句最多一个，一段最多两处。";
  return {
    path: p,
    mode: abstract ? "抽象一点" : "可爱一点",
    text: tails + " 热梗意思拿不准、场合不合适，宁可不挂。全篇都是梗的是营销号，不是人——越省着用越像人。",
  };
}

function pickFishTalk() {
  const root = process.env.FISHTALK_HOME || join(HOME, ".fishtalk");
  const p = first([join(root, "文风包.md"), join(root, "pack.json")]);
  if (!p) return null;
  if (p.endsWith("pack.json")) {
    let j = null;
    try { j = JSON.parse(read(p)) } catch { return null }
    if (!j) return null;
    const median = (j.length && j.length.median) || 20;
    const noEnd = Math.round((j.noEndPunctRatio || 0) * 100);
    return { path: p, text: "真人短评：中位长度 " + median + " 字，" + noEnd + "% 结尾不加标点；别写鱼八股套话。" };
  }
  const md = read(p);
  const lines = md.split("\n");
  const bad = [];
  const statLines = [];
  let section = "";
  for (const s of lines) {
    const t = s.trim();
    if (t.indexOf("##") === 0) { section = t.indexOf("别这么说") >= 0 ? "bad" : (t.indexOf("真人怎么说话") >= 0 ? "stat" : ""); continue }
    if (section === "bad" && t.indexOf("- ") === 0) bad.push(t.slice(2).trim());
    if (section === "stat" && t.indexOf("-") === 0 && statLines.length < 3) statLines.push(t.slice(1).trim());
  }
  const parts = [];
  if (statLines.length) parts.push("真人短评的样子：" + statLines.join("；") + "。");
  if (bad.length) parts.push("这些是鱼八股 / AI 腔，一个都别用：" + bad.map((x) => "「" + x + "」").join("") + "。");
  if (!parts.length) parts.push("按真人短评写：短句、直接说具体的东西，别写「这条我认」「我记下了」这类套话。");
  return { path: p, text: parts.join("") };
}

function pickMeme() {
  const p = first([join(HOME, ".dsh", "memewiki.json")]);
  if (!p && !existsSync(join(NODE_MODULES, "dsh-memewiki"))) return null;
  let cfg = {};
  if (p) { try { cfg = JSON.parse(read(p)) || {} } catch { cfg = {} } }
  const level = Math.max(0, Math.min(100, Math.round(Number(cfg["串子程度"]) || 0)));
  let scale = "";
  if (cfg["串子开关"]) {
    if (level <= 20) scale = "[玩梗尺度 很低] 把对面当真人尊重；黑称一律不接、不复读，遇到侮辱性外号点一句它为什么不好，不跟着起哄。";
    else if (level <= 45) scale = "[玩梗尺度 偏低] 可以损操作损发挥，不损长相不损病；别人先用黑称且明显在玩，接半句；不带头用。";
    else if (level <= 70) scale = "[玩梗尺度 中等] 按社区语境玩，损操作战绩名言都行；冲家人的词不带头用。";
    else scale = "[玩梗尺度 很高] 放开串，但只对真事，不自己编新攻击。";
  }
  const style = cfg.reply_style === "plain"
    ? "不熟的梗别装懂，承认不确定比硬编强。"
    : cfg.reply_style === "meme" ? "可以主动抛一个相关的梗把场子接热，但一条评论最多一个。" : "";
  const text = "【梗百科】遇到梗：拿不准的别用（这一轮没有查梗工具，别凭印象编）；认得出的梗先接梗、别科普，像本来就会；只有对方明确问「这什么梗」才解释一两句；查不到就说不知道，别硬编、也别把两个不相干的梗拼一起；短句，别客服腔。" + style + scale;
  return { path: p || "(dsh-memewiki installed)", text };
}

let cache = { at: 0, value: null };

export function collectHumanTone() {
  const now = Date.now();
  if (cache.value && now - cache.at < 60000) return cache.value;
  const tone = pickTone();
  const flavor = pickFlavor();
  const fish = pickFishTalk();
  const meme = pickMeme();
  const parts = [];
  parts.push(tone
    ? "【人味插件 · 说话的松紧】写评论 / 私信时按这几条来：\n" + tone.text
    : "【人味插件 · 说话的松紧】短评别写报告腔：句子说人话，偶尔留一点犹豫、句尾小尾巴，别堆结构腔，事实别改。"
  );
  if (flavor) parts.push("【人味附属包 · " + flavor.mode + "】" + flavor.text);
  if (fish) parts.push("【fishtalk 文风包】" + fish.text);
  if (meme) parts.push(meme.text);
  const value = {
    parts,
    sources: [tone, flavor, fish, meme].filter(Boolean).map((x) => x.path).filter(Boolean),
    missing: [!tone && "dsh-fish-tone", !flavor && "dsh-fish-tone-flavor", !fish && "fishtalk", !meme && "dsh-memewiki"].filter(Boolean),
  };
  cache = { at: now, value };
  return value;
}

export function humanToneText(c) {
  const col = c || collectHumanTone();
  if (!col.parts.length) return "";
  return "\n\n=== 写作的人味要求（评论 / 私信按这个写，日报不受这条管）===\n"
    + col.parts.join("\n\n")
    + "\n⚠️ 评论和私信是公开文字：只加语气、不改事实；代码 / 数字 / 链接 / 路径一个字都别加。";
}

export function humanToneBlock() { return humanToneText(collectHumanTone()) }