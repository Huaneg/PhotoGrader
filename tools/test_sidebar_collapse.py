"""Check all sidebar collapse tails in WebView2; accepts an optional exe path."""
import json
import tempfile

from test_stage2_ui import run_app_with_eval

SETUP = r"""(() => {
    const sections = Array.from(document.querySelectorAll('.mod[data-mod]'));
    if (sections.length !== 5) throw new Error('Expected five sidebar sections');
    const clip = (section) => section.querySelector('.modBodyClip, .modBody');
    window.__sidebarExpected = sections.map(section => ({
        name: section.dataset.mod,
        height: clip(section).getBoundingClientRect().height
    }));
    window.__sidebarCheckOpen = (test) => {
        const details = sections.map((section, i) => ({
            name: section.dataset.mod,
            expanded: section.querySelector('.modHead').getAttribute('aria-expanded') === 'true',
            height: clip(section)?.getBoundingClientRect().height || 0,
            expected: window.__sidebarExpected[i].height
        }));
        return { test, ok: details.every(s => s.expanded && Math.abs(s.height - s.expected) < 1), details };
    };
    const lastHeight = sections.map(section => clip(section).getBoundingClientRect().height);
    sections.forEach(section => section.querySelector('.modHead').click());
    const started = performance.now();
    const sample = () => {
        sections.forEach((section, i) => {
            const h = clip(section)?.getBoundingClientRect().height || 0;
            if (h > 0) lastHeight[i] = h;
        });
        if (performance.now() - started < 1500) requestAnimationFrame(sample);
        else {
            const details = sections.map((section, i) => ({
                name: section.dataset.mod,
                removed: !clip(section),
                lastHeight: lastHeight[i],
                reduced: matchMedia('(prefers-reduced-motion: reduce)').matches
            }));
            window.__sidebarCollapse = { test: 'sidebar_collapse_tail',
                ok: details.every(s => s.removed && (s.reduced || s.lastHeight < 1.25)), details };
        }
    };
    requestAnimationFrame(sample);
    return 'sampling sidebar collapse';
})()"""

ACTIONS = [
    SETUP,
    'window.__sidebarCollapse',
    """(() => {
        document.querySelectorAll('.mod .modHead').forEach(button => button.click());
        return 'expand all sections';
    })()""",
    "window.__sidebarCheckOpen('sidebar_expand_geometry')",
    """(() => {
        document.querySelectorAll('.mod .modHead').forEach(button => button.click());
        setTimeout(() => {
            document.querySelectorAll('.mod .modHead').forEach(button => button.click());
        }, 30);
        return 'close and reopen after 30ms';
    })()""",
    "window.__sidebarCheckOpen('sidebar_rapid_reopen')",
]


def main():
    expected = {'sidebar_collapse_tail', 'sidebar_expand_geometry', 'sidebar_rapid_reopen'}
    with tempfile.TemporaryDirectory(prefix='photograder_sidebar_') as gallery:
        for mode, args in [('normal', []), ('reduced', ['--reduced-motion'])]:
            executed, logs = run_app_with_eval(ACTIONS, extra_args=args, gallery_root=gallery)
            assert executed, f'{mode}: app failed'
            results = {}
            for line in logs:
                value = json.loads(line)
                if isinstance(value, str):
                    value = json.loads(value) if value.startswith('{') else None
                if isinstance(value, dict) and value.get('test') in expected:
                    results[value['test']] = value
            assert results.keys() == expected, f'{mode}: missing results: {results}'
            for name, result in results.items():
                assert result.get('ok') is True, f'{mode}: {result}'
                print(f'PASS {mode}: {name}: {result["details"]}')


if __name__ == '__main__':
    main()
