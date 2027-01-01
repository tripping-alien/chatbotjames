// Unit tests for LaTeX math formatting edge cases & Cloud client safeguards
import assert from 'assert';
import fs from 'fs';

let passed = 0;
function check(name, fn) {
    try {
        fn();
        console.log('PASS:', name);
        passed++;
    } catch (e) {
        console.error('FAIL:', name, '-', e.message);
        process.exitCode = 1;
    }
}

const rendererSrc = fs.readFileSync(new URL('../core/message-renderer.js', import.meta.url), 'utf8');
const cloudSrc = fs.readFileSync(new URL('../core/cloud-client.js', import.meta.url), 'utf8');

// Extract the exact math regexes from core/message-renderer.js so tests stay coupled to source
const dispLine = rendererSrc.split('\n').find(l => l.includes('processedText.replace(') && l.includes('renderMathToken(a ?? b, true)') || l.includes('MATH_PLACEHOLDER') && false)
    || rendererSrc.match(/\/\/ Display math:[^\n]*\r?\n\s*processedText = processedText\.replace\((.+?), \(/);
const inlLine = rendererSrc.match(/\/\/ Inline math:[^\n]*\r?\n\s*processedText = processedText\.replace\((.+?), \(/);
assert(dispLine && inlLine, 'Math regexes must exist in core/message-renderer.js');

const DISPLAY_RE = eval(dispLine[1]);
const INLINE_RE = eval(inlLine[1]);
const CODE_RE = /```[\s\S]*?```|`[^`\n]+`/g;

function extractMathTokens(text) {
    const codeSpans = [];
    let s = text.replace(CODE_RE, (m) => {
        const i = codeSpans.push(m) - 1;
        return `CODESPAN_${i}_END`;
    });
    const tokens = [];
    s = s.replace(DISPLAY_RE, (_, a, b) => {
        tokens.push({ display: true, tex: (a ?? b).trim() });
        return 'MATH_D';
    });
    s = s.replace(INLINE_RE, (_, a, b) => {
        tokens.push({ display: false, tex: (a ?? b).trim() });
        return 'MATH_I';
    });
    codeSpans.forEach((sp, i) => { s = s.replace(`CODESPAN_${i}_END`, () => sp); });
    return { tokens, text: s };
}

check('Display math $$...$$ and \\[...\\] extracted cleanly', () => {
    const { tokens } = extractMathTokens('Formula:\n$$E = mc^2$$\nand also:\n\\[a^2 + b^2 = c^2\\]');
    assert.strictEqual(tokens.length, 2);
    assert.strictEqual(tokens[0].display, true);
    assert.strictEqual(tokens[0].tex, 'E = mc^2');
    assert.strictEqual(tokens[1].display, true);
    assert.strictEqual(tokens[1].tex, 'a^2 + b^2 = c^2');
});

check('Inline math \\(...\\) and $...$ extracted cleanly', () => {
    const { tokens } = extractMathTokens('Given \\(x > 0\\) and $f(x) = x^2$.');
    assert.strictEqual(tokens.length, 2);
    assert.strictEqual(tokens[0].display, false);
    assert.strictEqual(tokens[0].tex, 'x > 0');
    assert.strictEqual(tokens[1].display, false);
    assert.strictEqual(tokens[1].tex, 'f(x) = x^2');
});

check('Currency amounts ($5, $10.50, $500-$1000) are NOT parsed as math', () => {
    const { tokens, text } = extractMathTokens('It costs $5 or $10.50, and range is $500-$1000 total.');
    assert.strictEqual(tokens.length, 0);
    assert(text.includes('$500-$1000'));
});

check('Escaped \\$ is NOT parsed as math', () => {
    const { tokens } = extractMathTokens('Use literal \\$x\\$ in bash.');
    assert.strictEqual(tokens.length, 0);
});

check('Inline code and fenced code protect $HOME and $$x$$ from math parser', () => {
    const { tokens, text } = extractMathTokens('Run `echo $HOME` or\n```sh\n$$not_math$$\n```\nwhile $a+b$ renders.');
    assert.strictEqual(tokens.length, 1);
    assert.strictEqual(tokens[0].tex, 'a+b');
    assert(text.includes('`echo $HOME`'));
    assert(text.includes('$$not_math$$'));
});

check('DOMPurify allowlist permits KaTeX MathML/SVG tags and pending attrs', () => {
    assert(rendererSrc.includes("'math'") && rendererSrc.includes("'semantics'") && rendererSrc.includes("'mrow'"));
    assert(rendererSrc.includes("'data-katex-pending'") && rendererSrc.includes("'data-katex-tex'"));
    assert(rendererSrc.includes('trust: false'));
});

check('Cloud client uses 5-minute (300000ms) timeout', () => {
    assert(cloudSrc.includes('300000'));
    assert(cloudSrc.includes('5 minutes'));
});

console.log(`Passed ${passed} math/cloud checks.`);
