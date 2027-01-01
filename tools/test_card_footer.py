"""Check narrow-card controls in real WebView2; accepts an optional exe path."""
import json
import os
import struct
import tempfile
import zlib

from test_stage2_ui import run_app_with_eval


def write_png(path, width, height, rgb):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    pixels = (b'\0' + bytes(rgb) * width) * height
    with open(path, 'wb') as stream:
        stream.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>2I5B', width, height, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(pixels)) + chunk(b'IEND', b''))


SETUP = r"""((mode, size) => {
    window.__setViewMode(mode);
    const input = document.getElementById('thumbSize');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, size);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnSelectAll').click();
    document.getElementById('wall').scrollTop = 0;
    document.activeElement?.blur();
    return 'set ' + mode + ' ' + size;
})"""

CHECK = r"""(() => {
    const wall = document.getElementById('wall').getBoundingClientRect();
    const details = Array.from(document.querySelectorAll('.card')).map(card => {
        const box = card.getBoundingClientRect();
        const foot = card.querySelector('.foot').getBoundingClientRect();
        const narrow = box.width < 164;
        const reveal = !narrow || card.matches(':hover, :focus-within');
        const labels = card.querySelector('.footLabels').getBoundingClientRect();
        const visible = box.top >= wall.top && box.bottom < wall.bottom - 60;
        const controls = Array.from(card.querySelectorAll('.starText, .labelPick'))
            .filter(control => control.getClientRects().length).map(control => {
                const rect = control.getBoundingClientRect();
                const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
                return { inside: rect.left >= box.left + 1 && rect.right <= box.right - 1 + .1
                        && rect.top >= box.top + 1 && rect.bottom <= box.bottom - 1 + .1,
                    intact: rect.width >= 12.9 && rect.height >= 12.9,
                    hit: !visible || target === control || control.contains(target) };
            });
        return { index: card.dataset.index, width: box.width, narrow, reveal, visible,
            ok: foot.height === 28 && controls.length === (reveal ? 10 : 5)
                && (!narrow || (reveal ? labels.bottom < foot.top : labels.width === 0))
                && controls.every(c => c.inside && c.intact && c.hit) };
    });
    return { test: 'card_footer_geometry', mode: window.__state.viewMode, size: window.__state.thumbWidth,
        ok: details.length > 0 && details.some(c => c.visible) && details.every(c => c.ok), details };
})()"""

CLICK = r"""(() => {
    const card = document.querySelector('.card.narrow') || document.querySelector('.card');
    card.focus();
    const index = Number(card.dataset.index);
    const controls = Array.from(card.querySelectorAll('.starText, .labelPick'));
    window.__footerCommands = [];
    const original = window.chrome.webview.postMessage.bind(window.chrome.webview);
    window.chrome.webview.postMessage = command => {
        if (command.cmd === 'setGrade') window.__footerCommands.push(command);
        original(command);
    };
    let clicked = 0;
    const ringChecks = [];
    const next = () => {
        if (clicked > 5) {
            const label = controls[clicked - 1];
            const style = getComputedStyle(label);
            ringChecks.push(label.classList.contains('on') && style.boxShadow !== 'none'
                && style.boxShadow.split(/,(?![^()]*\))/).every(shadow => shadow.includes('inset')));
        }
        if (clicked === controls.length) {
            const commands = window.__footerCommands;
            const selectionRingsInside = ringChecks.length === 5 && ringChecks.every(Boolean);
            window.__footerClicks = { test: 'card_footer_hit_test_clicks', clicked, selectionRingsInside,
                ok: selectionRingsInside && clicked === 10 && commands.length === 10
                    && commands.every((c, i) => c.index === index
                        && (i < 5 ? c.rating === i + 1 : c.label === i - 4)), commands };
            return;
        }
        const rect = controls[clicked].getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        const target = document.elementFromPoint(x, y);
        if (target) target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
        clicked++;
        setTimeout(next, 180);
    };
    next();
    return 'click all five stars and all five labels via hit testing';
})()"""


def main():
    with tempfile.TemporaryDirectory(prefix='photograder_footer_') as gallery:
        for i in range(18):
            width, height = [(80, 120), (60, 180), (180, 100)][i % 3]
            write_png(os.path.join(gallery, f'{i:02}.png'), width, height, (60 + i * 5, 130, 175))
        for reduced in [False, True]:
            actions = []
            for mode, size in [('wall', 120), ('wall', 180), ('wall', 320), ('grid', 120), ('grid', 320), ('wall', 120)]:
                actions += [f'{SETUP}({json.dumps(mode)}, {size})', CHECK]
            actions += [CLICK, 'window.__footerClicks']
            executed, logs = run_app_with_eval(actions, extra_args=['--reduced-motion'] if reduced else [],
                                               gallery_root=gallery, timeout=100)
            assert executed, 'app failed'
            results = []
            for line in logs:
                value = json.loads(line)
                if isinstance(value, str) and value.startswith('{'):
                    value = json.loads(value)
                if isinstance(value, dict) and value.get('test', '').startswith('card_footer_'):
                    results.append(value)
            assert len(results) == 7, f'missing results: {results}'
            for result in results:
                assert result.get('ok') is True, f'reduced={reduced}: {result}'
                summary = {k: v for k, v in result.items() if k not in ['details', 'commands']}
                if 'details' in result:
                    summary['cards'] = len(result['details'])
                    summary['minimumWidth'] = min(c['width'] for c in result['details'])
                print(f'PASS reduced={reduced}: {json.dumps(summary)}')


if __name__ == '__main__':
    main()
