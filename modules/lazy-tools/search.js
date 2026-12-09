/**
 * dsh-azure-glass · lazy-tools/search.js
 * 工具目录检索：精确名匹配 + 中英文关键词加权。
 */

import { classifyToolGroup } from './config.js';

function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const tokens = [];
  // 英文/数字按非字母数字切分；中文按 2-gram 切分
  for (const part of s.split(/[^a-z0-9\u4e00-\u9fff]+/)) {
    if (!part) continue;
    if (/[\u4e00-\u9fff]/.test(part)) {
      if (part.length <= 2) {
        tokens.push(part);
      } else {
        for (let i = 0; i + 1 < part.length; i += 1) tokens.push(part.slice(i, i + 2));
      }
    } else {
      tokens.push(part);
    }
  }
  return tokens;
}

function scoreEntry(name, description, query) {
  const q = String(query || '').trim();
  if (!q) return 0;
  const lname = name.toLowerCase();
  const ldesc = String(description || '').toLowerCase();
  const lq = q.toLowerCase();
  let score = 0;
  if (lname === lq) score = Math.max(score, 100);
  else if (lname.includes(lq)) score = Math.max(score, 40);
  const nameTokens = tokenize(name);
  if (score < 40 && nameTokens.includes(lq)) score = Math.max(score, 20);
  if (ldesc.includes(lq)) score = Math.max(score, 10);
  else if (score < 10 && tokenize(description).includes(lq)) score = Math.max(score, 5);
  return score;
}

/**
 * 检索工具目录。
 * @param {Map<string, object>} catalogMap name -> tool schema
 * @param {{ tool_names?: string[], queries?: string[], limit?: number }} opts
 * @returns {{ name, description, parameters, group, score }[]}
 */
export function searchCatalog(catalogMap, opts) {
  const map = catalogMap instanceof Map ? catalogMap : new Map(Object.entries(catalogMap || {}));
  const toolNames = Array.isArray(opts?.tool_names) ? opts.tool_names.map(String) : [];
  const queries = Array.isArray(opts?.queries) ? opts.queries.map(String) : [];
  const limit = Number.isFinite(Number(opts?.limit)) && Number(opts.limit) > 0 ? Math.floor(Number(opts.limit)) : 12;
  const scores = new Map();
  for (const wanted of toolNames) {
    const w = String(wanted || '').toLowerCase();
    for (const name of map.keys()) {
      const lname = name.toLowerCase();
      let s = 0;
      if (lname === w) s = 100;
      else if (lname.includes(w)) s = 40;
      if (s > 0) scores.set(name, Math.max(scores.get(name) || 0, s));
    }
  }
  for (const q of queries) {
    for (const [name, toolObj] of map.entries()) {
      const s = scoreEntry(name, toolObj?.description, q);
      if (s > 0) scores.set(name, Math.max(scores.get(name) || 0, s));
    }
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, score]) => {
      const toolObj = map.get(name) || {};
      return {
        name,
        description: typeof toolObj.description === 'string' ? toolObj.description : '',
        parameters: toolObj.parameters ?? toolObj.schema ?? { type: 'object', properties: {} },
        group: classifyToolGroup(name),
        score
      };
    });
}
