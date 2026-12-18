// ==UserScript==
// @name         PTA 题库导出（多题 / 判断题增强版）
// @namespace    dsh.pta.export
// @version      2.5.4
// @description  提取 PTA 考试/作业页面上的全部题目（单选题、判断题、程序填空题、编程题），只保留题干与选项，导出 Markdown 或复制到剪贴板。纯读取 DOM，不点击、不提交任何答案。
// @author       dsh
// @license      MIT
// @match        https://pintia.cn/*
// @match        https://www.pintia.cn/*
// @grant        GM_setClipboard
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/Muyuanqiliu/pta-question-export/main/pta-question-export.user.js
// @updateURL    https://raw.githubusercontent.com/Muyuanqiliu/pta-question-export/main/pta-question-export.user.js
// @supportURL   https://github.com/Muyuanqiliu/pta-question-export/issues
// @tag          题目导出
// @tag          PTA
// @tag          Markdown
// @tag          学习
// @tag          题库管理
// ==/UserScript==

/*
 * 实现思路（独立实现，不依赖任何 PTA 的 class 名）
 *
 * 1) 切题
 *    有题号的页面（考试回顾页）：找文本形如 1-1 / 2-10 的最内层元素作锚点，
 *    从锚点向上扩到"再往上就会包含别的题号"为止，得到一道题的边界。
 *    没有题号的页面（编程题单题页）：用"输入格式/输出格式/输入样例/输出样例"
 *    这类稳定的文字标记作为锚点，取它们的最深公共祖先当题目区域。
 *    注意不能按"文字最多的节点"猜——代码编辑器里的代码往往比题面还长。
 *
 * 2) 选项
 *    PTA 把 "A." 和选项正文渲染成两个元素，字母还可能排在正文之后，所以不能
 *    按"A. 开头"识别。做法：找文本正好是 "A."~"H." 的叶子元素当标签，向上
 *    找到"只含这一个标签"的行容器，行内去掉标签剩下的就是选项正文。
 *    判断题的 T / F 同理。
 *
 * 3) 题干
 *    边界内做块级遍历：落在选项行里的节点跳过；整块命中噪音模式的丢弃；
 *    代码编辑器（contenteditable）按体积区分——大的当"作答代码"丢掉，小的
 *    当样例保留并清掉行号。最后再逐行清洗一遍漏网的选项文字。
 */

(function () {
    'use strict';

    var CFG = {
        NUM_RE: /^(\d{1,3})\s*-\s*(\d{1,3})$/,
        LETTER_RE: /^([A-H])\s*[.、．]$/,
        TYPE_RE: /(不定项选择题|判断题|单选题|多选题|程序填空题|函数题|编程题|填空题|简答题|选择题)/,
        // 编程题页面的题目标记（不同学校版本基本都用这几个词）
        STMT_RE: /^(任务描述|题目描述|输入格式|输出格式|输入样例|输出样例|样例输入|样例输出|输入描述|输出描述|提示)[:：]?$/,
        INLINE_TAGS: ['span', 'b', 'i', 'em', 'strong', 'code', 'small', 'sub', 'sup', 'font', 'mark', 'u', 's', 'br', 'input', 'img', 'a'],
        // 超过这个长度的 contenteditable 当作"作答代码"，整块丢弃
        EDITOR_MAX: 1200,
        NOISE: [
            /^分数\s*\d+$/,
            /^分数$/,
            /^作者(\s|$)/,
            /^单位(\s|$)/,
            /^评测结果$/,
            /^得分$/,
            /^\d+\s*分$/,
            /^答案(正确|错误|部分正确)$/,
            /^部分正确$/,
            /^(内部错误|编译错误|运行超时|内存超限|格式错误|多种错误|答案错误)$/,
            /^题目总览$/,
            /^作答\s*\/\s*题数$/,
            /^图例$/,
            /^当前[\d\s\-]+项/,
            /^共\d+项$/,
            /^Toggle Sidebar$/i,
            /^(概览|题目列表|提交列表|排名|已结束)$/,
            /^答题已结束/,
            /^仅供题目浏览$/,
            /^(复制内容|格式|全屏|收起|展开|▸|▾|\[ in \]|\[ out \])$/i,
            /^(代码长度限制|时间限制|内存限制|栈限制)$/,
            /^\d+\s*(KB|MB|GB|ms|s|B)$/i,
            /^[A-Za-z+#.]{2,14}\s*\([A-Za-z+0-9]+\)$/,   // Java (javac) 这类语言选择器
            /^(全屏浏览|切换布局|题目描述|返回列表|收起侧栏)$/
        ]
    };

    // ---------------- 基础工具 ----------------
    function plain(el) {
        return (el && el.textContent ? el.textContent : '').replace(/\s+/g, ' ').trim();
    }

    function cleanText(t) {
        if (!t) return '';
        var lines = String(t).split('\n').map(function (l) {
            return l.replace(/[ \t\u00a0\u3000]+/g, ' ').trim();
        });
        var out = [];
        for (var i = 0; i < lines.length; i++) {
            if (lines[i] === '' && out.length && out[out.length - 1] === '') continue;
            out.push(lines[i]);
        }
        return out.join('\n').replace(/^\n+|\n+$/g, '');
    }

    function isNoise(t) {
        if (!t) return true;
        for (var i = 0; i < CFG.NOISE.length; i++) if (CFG.NOISE[i].test(t)) return true;
        return false;
    }

    function isInlineOnly(el) {
        for (var i = 0; i < el.children.length; i++) {
            var tag = el.children[i].tagName.toLowerCase();
            if (CFG.INLINE_TAGS.indexOf(tag) === -1) return false;
        }
        return el.children.length > 0 || (el.textContent || '').length > 0;
    }

    function isEditorEl(el) {
        if (!el || !el.tagName) return false;
        var tag = el.tagName.toLowerCase();
        if (tag === 'textarea') return true;
        var ce = el.getAttribute && el.getAttribute('contenteditable');
        return ce === 'true' || ce === '' || ce === 'plaintext-only';
    }

    // 行号列的特征：内容只有数字，且正好是 1,2,3… 递增
    function numsOf(t) {
        var s = String(t == null ? '' : t).trim();
        if (!/^\d{1,4}(\s+\d{1,4})*$/.test(s)) return null;
        return s.split(/\s+/).map(Number);
    }

    function isAscendingFrom1(arr) {
        if (!arr || !arr.length) return false;
        for (var i = 0; i < arr.length; i++) if (arr[i] !== i + 1) return false;
        return true;
    }

    function isGutterEl(el) {
        return isAscendingFrom1(numsOf(plain(el)));
    }

    // 去掉代码块开头连续的递增行号
    function cleanCode(t) {
        var lines = String(t || '').split('\n');
        var i = 0, expect = 1;
        while (i < lines.length) {
            if (lines[i].trim() === String(expect)) { expect++; i++; continue; }
            break;
        }
        return lines.slice(i).join('\n').replace(/\s+$/, '');
    }

    // CodeMirror 代码块：逐行读 .cm-line，避免 innerText 带出行号与工具栏
    function readCodeMirror(node) {
        var lines = node.querySelectorAll('.cm-line');
        if (!lines.length) return null;
        var out = [];
        for (var i = 0; i < lines.length; i++) {
            out.push((lines[i].textContent || '').replace(/\s+$/, ''));
        }
        var content = node.querySelector('.cm-content');
        var editable = !!(content && content.getAttribute('contenteditable') === 'true');
        return { code: out.join('\n'), editable: editable };
    }

    // ---------------- 1. 题号锚点 / 边界 ----------------
    function findAnchors() {
        var cands = [];
        var all = document.querySelectorAll('div,span,p,a,b,strong,em,i,h1,h2,h3,h4,h5,li,td,th');
        for (var i = 0; i < all.length; i++) {
            var el = all[i];
            if (el.children.length > 2) continue;
            var t = plain(el);
            if (!t || t.length > 14) continue;
            if (!CFG.NUM_RE.test(t)) continue;
            cands.push(el);
        }
        cands = cands.filter(function (n) {
            return !cands.some(function (o) { return o !== n && n.contains(o); });
        });
        cands.sort(function (a, b) {
            return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
        });
        return cands;
    }

    function cardOf(anchor, anchors) {
        var cur = anchor, guard = 0;
        while (cur.parentElement && guard++ < 40) {
            var up = cur.parentElement;
            if (up === document.body || up === document.documentElement) break;
            var hitOther = anchors.some(function (o) { return o !== anchor && up.contains(o); });
            if (hitOther) break;
            cur = up;
        }
        return cur;
    }

    function lca(nodes) {
        if (!nodes.length) return null;
        var cur = nodes[0];
        while (cur && cur !== document.documentElement) {
            var all = nodes.every(function (n) { return cur.contains(n); });
            if (all) return cur;
            cur = cur.parentElement;
        }
        return null;
    }

    // 编程题：以题目标记为锚，取最深公共祖先
    function findStatementRoot() {
        var hits = [];
        var all = document.querySelectorAll('div,span,p,h1,h2,h3,h4,h5,h6,b,strong,dt,dd,label,li');
        for (var i = 0; i < all.length; i++) {
            var el = all[i];
            if (el.children.length) continue;
            var t = plain(el);
            if (!t || t.length > 16) continue;
            if (CFG.STMT_RE.test(t)) hits.push(el);
        }
        if (hits.length < 2) return null;
        var root = lca(hits);
        if (!root || root === document.body) return null;
        // 公共祖先太大说明这几个标记分散在页面各处，不可信
        var bodyLen = (document.body.innerText || '').length || 1;
        if ((root.innerText || '').length > bodyLen * 0.8) return null;
        return root;
    }

    function bestContentRoot() {
        if (!document.body) return null;
        var total = (document.body.innerText || '').length;
        if (!total) return document.body;
        var target = total * 0.55;
        var best = document.body, bestLen = total;
        var cands = document.body.querySelectorAll('div,main,article,section');
        for (var i = 0; i < cands.length; i++) {
            var len = (cands[i].innerText || '').length;
            if (len >= target && len < bestLen) { best = cands[i]; bestLen = len; }
        }
        return best;
    }

    // ---------------- 2. 选项配对 ----------------
    function countLetterLeaves(root) {
        var n = 0;
        var all = root.querySelectorAll('*');
        for (var i = 0; i < all.length; i++) {
            var el = all[i];
            if (el.children.length) continue;
            if (CFG.LETTER_RE.test(plain(el))) n++;
        }
        return n;
    }

    function rowOfLabel(el, card) {
        var cur = el, guard = 0;
        var baseLen = plain(el).length;
        while (cur.parentElement && cur.parentElement !== card && guard++ < 10) {
            var up = cur.parentElement;
            if (countLetterLeaves(up) > 1) break;
            if (plain(up).length > baseLen + 600) break;
            cur = up;
        }
        return cur;
    }

    function collectOptions(card) {
        var letters = [], judges = [];
        var all = card.querySelectorAll('*');
        for (var i = 0; i < all.length; i++) {
            var el = all[i];
            if (el.children.length) continue;
            var t = plain(el);
            if (!t) continue;
            var m = t.match(CFG.LETTER_RE);
            if (m) { letters.push({ el: el, letter: m[1] }); continue; }
            if (/^[TF]$/.test(t)) judges.push({ el: el });
        }

        // 取行内文字，但跳过"标签元素"本身——不能用正则删所有"字母."，
        // 那会把选项正文里的 "A.B"、"A.A" 也误删（2-6 就是这种情况）
        function textExcept(el, skip) {
            var out = '';
            for (var i = 0; i < el.childNodes.length; i++) {
                var n = el.childNodes[i];
                if (n === skip) continue;
                if (n.nodeType === 3) { out += n.textContent; continue; }
                if (n.nodeType !== 1) continue;
                var tag = n.tagName.toLowerCase();
                if (tag === 'script' || tag === 'style') continue;
                if (tag === 'br') { out += ' '; continue; }
                out += textExcept(n, skip);
            }
            return out;
        }

        var rows = [];
        var byLetter = {};

        letters.forEach(function (item) {
            var row = rowOfLabel(item.el, card);
            rows.push(row);
            if (byLetter[item.letter]) return;
            var content = textExcept(row, item.el);
            content = content.replace(/\s+/g, ' ').trim();
            if (content) byLetter[item.letter] = content;
        });

        judges.forEach(function (item) {
            rows.push(item.el.parentElement || item.el);
        });

        var opts = Object.keys(byLetter).sort().map(function (k) {
            return { letter: k, text: byLetter[k] };
        });

        if (!opts.length && judges.length) {
            var tf = [];
            judges.forEach(function (j) {
                var t = plain(j.el);
                if (tf.indexOf(t) === -1) tf.push(t);
            });
            opts = tf.map(function (t) { return { letter: '', text: t }; });
        }

        return { options: opts, rows: rows, letterCount: letters.length };
    }

    // ---------------- 3. 题干提取 ----------------
    function extractStem(card, excluded) {
        var parts = [];
        var type = '';

        function isExcluded(el) {
            for (var i = 0; i < excluded.length; i++) {
                var r = excluded[i];
                if (r === el || (r.contains && r.contains(el))) return true;
            }
            return false;
        }

        // 节点内部是否包着选项行（包着就不能整块取 innerText，必须继续往下拆）
        function containsExcluded(el) {
            for (var i = 0; i < excluded.length; i++) {
                var r = excluded[i];
                if (r !== el && el.contains && el.contains(r)) return true;
            }
            return false;
        }

        // 节点内部是否包着行号列
        function containsGutter(el) {
            var all = el.querySelectorAll ? el.querySelectorAll('*') : [];
            for (var i = 0; i < all.length; i++) {
                if (all[i].children.length === 0 && isGutterEl(all[i])) return true;
            }
            return false;
        }

        (function rec(el, depth) {
            if (depth > 60) return;
            for (var i = 0; i < el.childNodes.length; i++) {
                var node = el.childNodes[i];
                if (node.nodeType === 3) {
                    var t3 = cleanText(node.textContent);
                    if (t3) parts.push({ t: t3 });
                    continue;
                }
                if (node.nodeType !== 1) continue;

                var tag = node.tagName.toLowerCase();
                if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'svg') continue;
                if (isExcluded(node)) continue;
                if (isGutterEl(node)) continue;          // 代码框左侧的行号列

                // CodeMirror 代码块：只读的是样例（保留），可编辑的是作答代码（丢掉）
                if (node.classList && node.classList.contains('cm-editor')) {
                    var cm = readCodeMirror(node);
                    if (cm && !cm.editable && cm.code.length <= CFG.EDITOR_MAX) {
                        parts.push({ t: '```\n' + cm.code + '\n```' });
                    }
                    continue;
                }

                // 其他编辑器（textarea / contenteditable 富文本）：大的丢掉，小的当样例保留
                if (isEditorEl(node)) {
                    var code = cleanText(cleanCode(node.innerText || node.textContent || ''));
                    if (code && code.length <= CFG.EDITOR_MAX) {
                        parts.push({ t: '```\n' + code + '\n```' });
                    }
                    continue;
                }

                if (tag === 'img') {
                    var src = node.getAttribute('src') || '';
                    if (src) parts.push({ t: '![' + (node.getAttribute('alt') || '') + '](' + src + ')' });
                    continue;
                }
                if (tag === 'pre') {
                    var pre = cleanText(node.innerText || node.textContent || '');
                    if (pre) parts.push({ t: '```\n' + pre + '\n```' });
                    continue;
                }
                if (tag === 'br' || tag === 'hr') continue;

                var whole = plain(node);
                if (whole && isNoise(whole)) continue;

                // 题型标签
                if (whole && whole.length <= 12) {
                    var tm = whole.match(CFG.TYPE_RE);
                    if (tm && tm[0] === whole) { if (!type) type = whole; continue; }
                }

                // 行内混合结构 → 整块取 innerText；若里面包着选项行则继续往下拆
                if (isInlineOnly(node)) {
                    if (containsExcluded(node) || containsGutter(node)) { rec(node, depth + 1); continue; }
                    var txt2 = cleanText(node.innerText || node.textContent || '');
                    if (txt2) parts.push({ t: txt2 });
                    continue;
                }

                rec(node, depth + 1);
            }
        })(card, 0);

        return { parts: parts, type: type };
    }

    // 把独占一行的空位 ___ 拼回前后文（程序填空题的输入框是块级的，innerText 会强制换行）
    function inlineBlanks(t) {
        return String(t)
            .replace(/\n[ \t]*___[ \t]*\n/g, ' ___ ')
            .replace(/[ \t]+([;,)\]])/g, '$1')
            .replace(/([(\[{])[ \t]+/g, '$1')
            .replace(/[ \t]{2,}/g, ' ');
    }

    // 行号列只丢"1,2,3…递增"的连续段，避免把样例里的单个数字误删
    function dropNumberRuns(parts) {
        function isNum(t) { return !!numsOf(t); }
        var out = [], i = 0;
        while (i < parts.length) {
            if (!isNum(parts[i].t)) { out.push(parts[i]); i++; continue; }
            var j = i;
            while (j < parts.length && isNum(parts[j].t)) j++;
            var vals = parts.slice(i, j).map(function (p) { return Number(String(p.t).trim()); });
            if (j - i >= 2 && isAscendingFrom1(vals)) { i = j; continue; }   // 行号列
            for (var k = i; k < j; k++) out.push(parts[k]);
            i = j;
        }
        return out;
    }

    // 样例区的逐行内容拼成一块，避免每行之间空一行
    function joinSampleBlocks(lines) {
        var MRK = /^(输入样例|输出样例|样例输入|样例输出)[:：]?$/;
        var out = [], i = 0;
        while (i < lines.length) {
            if (!MRK.test(String(lines[i]).trim())) { out.push(lines[i]); i++; continue; }
            out.push(lines[i]); i++;
            var buf = [];
            while (i < lines.length &&
                   !MRK.test(String(lines[i]).trim()) &&
                   !/[:：]$/.test(String(lines[i]).trim())) {
                buf.push(String(lines[i]).trim());
                i++;
            }
            if (buf.length) out.push(buf.join('\n'));
        }
        return out;
    }

    // 兜底清洗：剔除漏进题干的选项文字
    function stripOptionLeak(lines, options) {
        var set = {};
        options.forEach(function (o) {
            var k = String(o.text || '').replace(/\s+/g, '');
            if (k) set[k] = 1;
        });
        var onlyTF = options.length > 0 && options.every(function (o) {
            return /^[TF]$/.test(String(o.text || '').trim());
        });

        function isLeak(s) {
            var raw = s.trim();
            if (!raw) return true;
            if (/^[A-H]\s*[.、．]$/.test(raw)) return true;
            if (/^[TF]$/.test(raw) && onlyTF) return true;
            var norm = raw.replace(/\s+/g, '');
            if (set[norm]) return true;
            var m = raw.match(/^[A-H]\s*[.、．]\s*(.*)$/);
            if (m && set[m[1].replace(/\s+/g, '')]) return true;
            return false;
        }

        var out = [];
        lines.forEach(function (line) {
            var kept = String(line).split('\n').filter(function (s) { return !isLeak(s); });
            var joined = kept.join('\n').replace(/^\n+|\n+$/g, '').trim();
            if (joined) out.push(joined);
        });
        return out;
    }

    // ---------------- 4. 组装一道题 ----------------
    function buildQuestion(num, card, pageType, opts) {
        var picked = collectOptions(card);
        var got = extractStem(card, picked.rows);
        var type = got.type;
        var parts = dropNumberRuns(got.parts);

        if (!type) {
            if (picked.options.length && picked.options.every(function (o) { return /^[TF]$/.test(o.text); })) type = '判断题';
            else if (picked.options.length) type = pageType || '选择题';
            else type = pageType || '';
        }

        var lines = [];
        parts.forEach(function (p) {
            var t = p.t;
            if (type.indexOf('填空') !== -1) t = inlineBlanks(t.replace(/\d{1,2}\s*分/g, '___'));
            var one = plain({ textContent: t });
            if (!one) return;
            if (one === num) return;
            if (/^\d{1,3}\s*-\s*\d{1,3}(\s|$)/.test(one)) return;   // 标题行（4-1 编程题（一））
            if (isNoise(one) && !opts.keepNoise) return;
            lines.push(t);
        });

        // 位置兜底：有字母标签却配不上正文时，把末尾 n 段当选项
        if (!picked.options.length && picked.letterCount >= 2 && lines.length > picked.letterCount) {
            var n = picked.letterCount;
            var tail = lines.splice(lines.length - n, n);
            picked.options = tail.map(function (t, i) {
                return { letter: String.fromCharCode(65 + i), text: plain({ textContent: t }) };
            });
        }

        if (picked.options.length) lines = stripOptionLeak(lines, picked.options);
        lines = joinSampleBlocks(lines);

        if (lines.length) lines[0] = lines[0].replace(/^\d{1,2}\s*[.、]\s*/, '');

        var stem = lines.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();

        var out = ['## ' + num + (type ? '（' + type + '）' : ''), ''];
        out.push(stem || '（题干为空）');

        if (picked.options.length) {
            out.push('');
            var onlyTF = picked.options.every(function (o) { return /^[TF]$/.test(o.text); });
            if (onlyTF) {
                out.push('选项：T（正确） / F（错误）');
            } else {
                picked.options.forEach(function (o) {
                    out.push((o.letter ? o.letter + '. ' : '') + o.text);
                });
            }
        }
        return out.join('\n');
    }

    // ---------------- 5. 页面题型推断 ----------------
    function detectPageType(cardCount) {
        if (!cardCount) return '';
        var body = document.body ? (document.body.innerText || '') : '';
        var re = /(不定项选择题|判断题|单选题|多选题|程序填空题|函数题|编程题|填空题)\s*(\d+)\s*\/\s*(\d+)/g;
        var map = {}, m;
        while ((m = re.exec(body)) !== null) map[m[1]] = parseInt(m[3], 10);
        var hit = Object.keys(map).filter(function (k) { return map[k] === cardCount; });
        return hit.length === 1 ? hit[0] : '';
    }

    // ---------------- 6. 主流程 ----------------
    function now() {
        var d = new Date(), pad = function (n) { return String(n).padStart(2, '0'); };
        return {
            stamp: d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()),
            human: d.toLocaleString()
        };
    }

    // 从标题区猜题号与题型（编程题页的标题形如 "4-1 编程题（一）"）
    function guessTitle(root) {
        var t = (root.innerText || '').slice(0, 400);
        var m = t.match(/(\d{1,3}\s*-\s*\d{1,3})\s*(编程题|函数题|单选题|多选题|判断题|程序填空题|填空题|选择题)/);
        if (!m) return { num: '题目', type: '' };
        return { num: m[1].replace(/\s+/g, ''), type: m[2] };
    }

    function extract(keepNoise) {
        var t = now();
        var opts = { keepNoise: !!keepNoise };
        var anchors = findAnchors();
        var head, body;

        if (!anchors.length) {
            var stmtRoot = findStatementRoot();
            var root = stmtRoot || bestContentRoot() || document.body;
            var guess = guessTitle(root);
            head = [
                '# PTA 题目导出', '',
                '> 来源：' + location.href,
                '> 时间：' + t.human,
                '> 题量：1 道（未发现独立题号，按单题页处理）',
                '> 题目区域：' + (stmtRoot ? '按题目标记定位' : '按正文体量兜底'), ''
            ].join('\n');
            body = buildQuestion(guess.num, root, guess.type, opts);
            return { count: 1, stamp: t.stamp, text: head + body };
        }

        var pageType = detectPageType(anchors.length);
        head = [
            '# PTA 题目导出', '',
            '> 来源：' + location.href,
            '> 时间：' + t.human,
            '> 题量：' + anchors.length + ' 道' + (pageType ? '（' + pageType + '）' : ''), ''
        ].join('\n');

        var chunks = [];
        for (var i = 0; i < anchors.length; i++) {
            var num = plain(anchors[i]).replace(/\s+/g, '');
            var card = cardOf(anchors[i], anchors);
            chunks.push(buildQuestion(num, card, pageType, opts));
            chunks.push('\n---\n');
        }

        return { count: anchors.length, stamp: t.stamp, text: head + '\n' + chunks.join('\n') };
    }

    // ---------------- 7. 调试 ----------------
    function debugInfo() {
        var anchors = findAnchors();
        var stmtRoot = findStatementRoot();
        var L = [];
        L.push('URL: ' + location.href);
        L.push('识别题号: ' + anchors.length + ' 个');
        if (anchors.length) {
            L.push('题号示例: ' + anchors.slice(0, 12).map(function (a) { return plain(a); }).join(' , '));
            L.push('页面题型推断: ' + (detectPageType(anchors.length) || '（未唯一匹配）'));
        }
        L.push('题目标记定位: ' + (stmtRoot ? '成功（<' + stmtRoot.tagName.toLowerCase() + '> 字数=' + plain(stmtRoot).length + '）' : '未找到（会用正文体量兜底）'));

        if (anchors[0]) {
            var card = cardOf(anchors[0], anchors);
            var picked = collectOptions(card);
            var got = extractStem(card, picked.rows);
            L.push('');
            L.push('第一题边界: <' + card.tagName.toLowerCase() + '> 字数=' + plain(card).length);
            L.push('选项行数: ' + picked.rows.length + ' → 选项: ' + JSON.stringify(picked.options));
            L.push('题干块数: ' + got.parts.length);
            L.push('');
            L.push('--- 边界 innerText 前 900 字 ---');
            L.push((card.innerText || '').slice(0, 900));
            L.push('');
            L.push('--- 第一题 outerHTML 前 1200 字（发给作者定位结构用）---');
            L.push(String(card.outerHTML || '').slice(0, 1200));
        } else if (stmtRoot) {
            var p2 = collectOptions(stmtRoot);
            var g2 = extractStem(stmtRoot, p2.rows);
            L.push('选项数: ' + p2.options.length + ' → ' + JSON.stringify(p2.options).slice(0, 300));
            L.push('题干块数: ' + g2.parts.length);
            L.push('');
            L.push('--- 题目区域 innerText 前 900 字 ---');
            L.push((stmtRoot.innerText || '').slice(0, 900));
            L.push('');
            L.push('--- 题目区域 outerHTML 前 1200 字（发给作者定位结构用）---');
            L.push(String(stmtRoot.outerHTML || '').slice(0, 1200));
        }
        return L.join('\n');
    }

    // ---------------- 8. 下载 ----------------
    function saveFile(text, filename) {
        var blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    }

    // ---------------- 9. 界面 ----------------
    function injectStyle() {
        var css = [
            '#pqx-bar{position:fixed;left:14px;bottom:14px;z-index:2147483000;display:flex;gap:8px;align-items:center;',
            'font:13px/1.4 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:rgba(32,32,32,.94);',
            'padding:8px 10px;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.35);color:#ddd}',
            '#pqx-bar button{border:none;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer;background:#2f7fd1;color:#fff}',
            '#pqx-bar button:hover{filter:brightness(1.12)}',
            '#pqx-bar button.pqx-grey{background:#4a4a4a;color:#ddd}',
            '#pqx-bar label{display:flex;align-items:center;gap:5px;cursor:pointer;user-select:none}',
            '#pqx-drawer{position:fixed;top:0;right:0;bottom:0;width:min(720px,52vw);z-index:2147483001;',
            'background:#1b1b1b;color:#ddd;display:none;flex-direction:column;box-shadow:-8px 0 28px rgba(0,0,0,.45);',
            'font:13px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}',
            '#pqx-drawer.pqx-open{display:flex}',
            '#pqx-dhead{display:flex;align-items:center;gap:10px;padding:10px 14px;background:#242424;border-bottom:1px solid #383838}',
            '#pqx-dhead strong{font-size:14px;flex:1}',
            '#pqx-dhead button{border:none;border-radius:6px;padding:5px 12px;font-size:12px;cursor:pointer;background:#3a3a3a;color:#ddd}',
            '#pqx-dhead button.pqx-primary{background:#2f7fd1;color:#fff}',
            '#pqx-dbody{flex:1;padding:10px 14px;overflow:hidden}',
            '#pqx-text{width:100%;height:100%;box-sizing:border-box;resize:none;background:#111;color:#cfcfcf;border:1px solid #333;',
            'border-radius:8px;padding:12px;font:12.5px/1.65 Consolas,Menlo,monospace;white-space:pre;overflow:auto}'
        ].join('');
        var s = document.createElement('style');
        s.textContent = css;
        document.head.appendChild(s);
    }

    function buildUI() {
        injectStyle();

        var bar = document.createElement('div');
        bar.id = 'pqx-bar';
        bar.innerHTML =
            '<button id="pqx-run">提取题目</button>' +
            '<label><input type="checkbox" id="pqx-filter" checked>只留题干和选项</label>' +
            '<button id="pqx-debug" class="pqx-grey">调试</button>';
        document.body.appendChild(bar);

        var drawer = document.createElement('div');
        drawer.id = 'pqx-drawer';
        drawer.innerHTML =
            '<div id="pqx-dhead">' +
            '<strong id="pqx-title">预览</strong>' +
            '<button id="pqx-copy" class="pqx-grey">复制</button>' +
            '<button id="pqx-save" class="pqx-primary">下载 .md</button>' +
            '<button id="pqx-close" class="pqx-grey">关闭</button>' +
            '</div>' +
            '<div id="pqx-dbody"><textarea id="pqx-text" spellcheck="false"></textarea></div>';
        document.body.appendChild(drawer);

        var ta = drawer.querySelector('#pqx-text');
        var title = drawer.querySelector('#pqx-title');
        var lastStamp = 'export';

        function open(t, text, stamp) {
            title.textContent = t;
            ta.value = text;
            if (stamp) lastStamp = stamp;
            drawer.classList.add('pqx-open');
        }
        function close() { drawer.classList.remove('pqx-open'); }

        function run() {
            try {
                var r = extract(!bar.querySelector('#pqx-filter').checked);
                open('预览 · ' + r.count + ' 道题', r.text, r.stamp);
            } catch (e) {
                open('提取出错', '出错：' + (e && e.message) + '\n\n' + (e && e.stack || ''), '');
            }
        }

        bar.querySelector('#pqx-run').addEventListener('click', run);
        bar.querySelector('#pqx-debug').addEventListener('click', function () {
            try { open('调试信息', debugInfo(), ''); }
            catch (e) { open('调试出错', String(e && e.stack || e), ''); }
        });
        drawer.querySelector('#pqx-close').addEventListener('click', close);
        drawer.querySelector('#pqx-save').addEventListener('click', function () {
            saveFile(ta.value, 'PTA题目-' + (lastStamp || 'export') + '.md');
        });
        drawer.querySelector('#pqx-copy').addEventListener('click', function () {
            try { GM_setClipboard(ta.value, 'text'); }
            catch (e) { ta.select(); document.execCommand('copy'); }
            var b = drawer.querySelector('#pqx-copy');
            b.textContent = '已复制';
            setTimeout(function () { b.textContent = '复制'; }, 1400);
        });

        document.addEventListener('keydown', function (e) {
            if (e.altKey && (e.key === 'e' || e.key === 'E')) run();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', buildUI);
    } else {
        buildUI();
    }
})();
