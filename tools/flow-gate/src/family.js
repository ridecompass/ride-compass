import { prose } from "./body.js";

// 要望ごとの切り出し（.claude/skills/file-issue/SKILL.md「分ける」）の本文の行「分割元: #N」。
const ORIGIN = /^分割元: #(\d+)\s*$/m;
export const originOf = (body) => Number(ORIGIN.exec(prose(body))?.[1]) || null;
export const originLine = (origin) => `分割元: #${origin}`;
