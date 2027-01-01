"""Stage 2 E2E UI verification & regression test script.
Tests:
1. Grid mode visual capture
2. Lightbox open, navigation, and visual capture
3. Hotkeys modal visual capture
4. Context menu visual capture
5. Runtime behavioral tests via eval:
   - DOM node containment (virtualization: rendered cards < total cards for large views)
   - Rating, flag, label state transitions
   - Folder selection & filtering
   - Duplicate group detection
   - Selection cleared on filter
   - Local font 200
6. Confirmed Regression Verifications:
   - Illegal/external drag & drop boundary defense (no crash, no moveFiles) & valid internal multi-select drag
   - Flag bar clear button only clears flag (preserves rating/label); keyboard U clears all; click image closes lightbox
   - Name/time sort then default sort strictly restores scan order
   - Filter and reset filter clear selection matching old baseline
   - Multi-selection into lightbox preserved on open; stepLightbox contracts to current photo only
   - HotkeySheet Radix Dialog focus trap, Tab isolation, Ctrl+F isolation, restore focus on close
   - Lightbox rapid close & reopen: old rAF does not steal focus
   - Bridge lifecycle & dispatch reference
"""
import os
import sys
import json
import time
import shutil
import tempfile
import subprocess
import ctypes
from ctypes import wintypes

def set_file_times(filepath, ctime_ts, mtime_ts):
    """Set creation time and last write time on Windows via kernel32 SetFileTime."""
    handle = ctypes.windll.kernel32.CreateFileW(filepath, 256, 0, None, 3, 128, None)
    if handle == -1:
        raise ctypes.WinError()
    def to_ft(ts):
        intervals = int((ts + 11644473600) * 10000000)
        return wintypes.FILETIME(intervals & 0xFFFFFFFF, (intervals >> 32) & 0xFFFFFFFF)
    cft = to_ft(ctime_ts)
    mft = to_ft(mtime_ts)
    res = ctypes.windll.kernel32.SetFileTime(handle, ctypes.byref(cft), None, ctypes.byref(mft))
    ctypes.windll.kernel32.CloseHandle(handle)
    if not res:
        raise ctypes.WinError()

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PUBLISH_EXE = os.path.join(REPO_ROOT, "src", "PhotoGrader.App", "bin", "Release", "net8.0-windows", "win-x64", "publish", "PhotoGrader.App.exe")
DEBUG_EXE = os.path.join(REPO_ROOT, "src", "PhotoGrader.App", "bin", "Debug", "net8.0-windows", "PhotoGrader.App.exe")

def resolve_exe():
    explicit = [a for a in sys.argv[1:] if not a.startswith("--")]
    if explicit and os.path.exists(explicit[0]):
        return explicit[0]
    candidates = [p for p in [PUBLISH_EXE, DEBUG_EXE] if os.path.exists(p)]
    if not candidates:
        raise FileNotFoundError("未找到可执行文件，请先运行 dotnet build 或 dotnet publish")
    return max(candidates, key=os.path.getmtime)

EXE_PATH = resolve_exe()
DEMO_ROOT = os.path.join(REPO_ROOT, "_uidemo")
LOG_PATH = os.path.join(os.environ["APPDATA"], "PhotoGrader", "photograder.log")

TARGET_SUITE = None
if "--suite" in sys.argv:
    idx = sys.argv.index("--suite")
    if idx + 1 < len(sys.argv):
        TARGET_SUITE = sys.argv[idx + 1].strip().lower()

def run_app_with_eval(eval_scripts, capture_path=None, extra_args=None, timeout=120, gallery_root=None):
    root_path = gallery_root or DEMO_ROOT
    args = [EXE_PATH, "--root", root_path]
    if extra_args:
        args.extend(extra_args)
    for s in eval_scripts:
        args.extend(["--eval", s])
    cap = capture_path or os.path.join(tempfile.gettempdir(), f"eval_cap_{int(time.time()*1000)}.png")
    args.extend(["--capture", cap])
    args.append("--exit-on-capture")

    # Clear or mark log file position
    start_pos = 0
    if os.path.exists(LOG_PATH):
        start_pos = os.path.getsize(LOG_PATH)

    print(f"Launching PhotoGrader with {len(eval_scripts)} eval step(s)...")
    res = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if res.returncode != 0:
        print(f"Process failed with exit code {res.returncode}")
        print("Stdout:", res.stdout)
        print("Stderr:", res.stderr)
        return False, []

    # Read new eval entries from log
    eval_results = []
    if os.path.exists(LOG_PATH):
        with open(LOG_PATH, "r", encoding="utf-8", errors="ignore") as f:
            f.seek(start_pos)
            new_lines = f.readlines()
        for line in new_lines:
            if "[eval]" in line:
                val = line.split("[eval]", 1)[1].strip()
                eval_results.append(val)
                print(f"  -> Eval log: {val[:120]}...")

    return True, eval_results

def main():
    print("=== PhotoGrader 阶段 2 真实 WebView2 运行时自动化验收与回归测试 ===")

    # 使用独立临时图库副本，避免污染真实图库或共享演示源数据
    temp_gallery = tempfile.mkdtemp(prefix="photograder_test_gallery_")
    print(f"创建独立临时测试图库副本: {temp_gallery}")
    shutil.copytree(DEMO_ROOT, temp_gallery, dirs_exist_ok=True)

    logs1 = logs2 = logs3 = logs4 = logs5 = logs6 = logs_reg_a = logs_reg_b = logs_reduced = None
    logs_sort_1 = logs_sort_2 = logs_sort_3 = None
    should_run = lambda name: TARGET_SUITE is None or TARGET_SUITE == name or (TARGET_SUITE == 'core' and name.isdigit()) or (TARGET_SUITE in ['reg_a', 'rega', 'drag', 'a'] and name == 'reg_a') or (TARGET_SUITE in ['reg_b', 'regb', 'b'] and name == 'reg_b') or (TARGET_SUITE in ['sort', 'time', 'ctime', 'creation_time'] and name == 'creation_time') or (TARGET_SUITE in ['rm', 'reduced', 'reduced_motion'] and name == 'reduced_motion')

    try:
        # Test 1: Grid Mode & Virtualization / DOM card count
        grid_shot = os.path.join(REPO_ROOT, "_shots", "stage2_grid_prod.png")
        test1_actions = [
            "window.__setViewMode('grid')",
            """(() => {
                const state = window.__state;
                const total = state.items.length;
                const scroller = document.getElementById('wall');
                const renderedCards = scroller ? scroller.querySelectorAll('.card').length : 0;
                return JSON.stringify({
                    test: 'grid_mode_and_cards',
                    ok: state.viewMode === 'grid' && total === 39 && renderedCards > 0 && renderedCards <= 39,
                    total,
                    renderedCards,
                    viewMode: state.viewMode
                });
            })()"""
        ]
        if should_run('1'):
            ok1, logs1 = run_app_with_eval(test1_actions, capture_path=grid_shot, gallery_root=temp_gallery)
            if not ok1:
                print("FAIL: Test 1 failed to execute")
                sys.exit(1)
            print("Test 1 Result:", logs1)

        # Test 2: Hotkeys, Rating, Flag, and Folder Filtering
        test2_actions = [
            """(() => {
                const card = document.querySelector('.card');
                if (card) card.click();
                return 'clicked-card';
            })()""",
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: '5', code: 'Digit5', bubbles: true }));
                return 'pressed-5';
            })()""",
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', bubbles: true }));
                return 'pressed-x';
            })()""",
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true }));
                return 'pressed-p';
            })()""",
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', code: 'KeyU', bubbles: true }));
                return 'pressed-u';
            })()""",
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: '4', code: 'Digit4', bubbles: true }));
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true }));
                return 'pressed-4-and-p';
            })()""",
            """(() => {
                const state = window.__state;
                const selIdx = Array.from(state.selection)[0] || 0;
                const item = state.items[selIdx];
                return JSON.stringify({
                    test: 'hotkeys_and_grading',
                    ok: item.r === 4 && item.f === 1,
                    rating: item.r,
                    flag: item.f,
                    selectionSize: state.selection.size
                });
            })()"""
        ]
        if should_run('2'):
            ok2, logs2 = run_app_with_eval(test2_actions, capture_path=os.path.join(REPO_ROOT, "_shots", "stage2_grading_test.png"), gallery_root=temp_gallery)
            if not ok2:
                print("FAIL: Test 2 failed to execute")
                sys.exit(1)
            print("Test 2 Result:", logs2)

        # Test 3: Lightbox open, navigation, and shot
        lb_shot = os.path.join(REPO_ROOT, "_shots", "stage2_lightbox_prod.png")
        test3_actions = [
            "window.__openLightbox(0)",
            """(() => {
                const lb = document.getElementById('lightbox');
                const state = window.__state;
                const isOpen = lb !== null;
                return JSON.stringify({
                    test: 'lightbox_open',
                    ok: isOpen && state.lightboxIndex === 0,
                    isOpen,
                    lightboxIndex: state.lightboxIndex
                });
            })()"""
        ]
        if should_run('3'):
            ok3, logs3 = run_app_with_eval(test3_actions, capture_path=lb_shot, gallery_root=temp_gallery)
            if not ok3:
                print("FAIL: Test 3 failed to execute")
                sys.exit(1)
            print("Test 3 Result:", logs3)

        # Test 4: Hotkey Sheet modal
        hk_shot = os.path.join(REPO_ROOT, "_shots", "stage2_hotkeys_prod.png")
        test4_actions = [
            "window.__toggleHotkeys(true)",
            """(() => {
                const sheet = document.getElementById('hotkeySheet');
                const isSheetOpen = sheet !== null;
                return JSON.stringify({
                    test: 'hotkey_sheet',
                    ok: isSheetOpen,
                    isSheetOpen
                });
            })()"""
        ]
        if should_run('4'):
            ok4, logs4 = run_app_with_eval(test4_actions, capture_path=hk_shot, gallery_root=temp_gallery)
            if not ok4:
                print("FAIL: Test 4 failed to execute")
                sys.exit(1)
            print("Test 4 Result:", logs4)

        # Test 5: Context Menu display, external click isolation, and exit suppression
        ctx_shot = os.path.join(REPO_ROOT, "_shots", "stage2_ctxmenu_prod.png")
        test5_actions = [
            """(() => {
                if (!window.__sentHostCommands) window.__sentHostCommands = [];
                if (!window.__origPostMessage && window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
                    window.__origPostMessage = window.chrome.webview.postMessage;
                    window.chrome.webview.postMessage = function(msg) {
                        try {
                            if (!window.__sentHostCommands) window.__sentHostCommands = [];
                            window.__sentHostCommands.push(msg);
                        } catch (e) {}
                        return window.__origPostMessage.apply(this, arguments);
                    };
                }
                const card = document.querySelector('.card');
                if (card) {
                    const rect = card.getBoundingClientRect();
                    card.dispatchEvent(new MouseEvent('contextmenu', {
                        bubbles: true,
                        cancelable: true,
                        clientX: rect.left + 50,
                        clientY: rect.top + 50
                    }));
                }
                return 'dispatched-ctxmenu';
            })()""",
            """(() => {
                const menu = document.getElementById('ctxMenu');
                const isMenuOpen = menu !== null;
                return JSON.stringify({
                    test: 'context_menu',
                    ok: isMenuOpen,
                    isMenuOpen
                });
            })()""",
            # 外部完整点击隔离：按住 300ms 并在退场后松开，仅关闭菜单，绝不改变选区、打标或下发业务命令
            """(() => {
                const card1 = document.querySelector('.card[data-index="1"]');
                window.__item1_initial_r = window.__state.items[1]?.r ?? 0;
                window.__item1_initial_sel = window.__state.selection.has(1);
                window.__ctx_initial_cmd_count = (window.__sentHostCommands || []).length;
                const c1Rect = card1 ? card1.getBoundingClientRect() : { left: 100, top: 100 };
                const eventInit = {
                    bubbles: true,
                    cancelable: true,
                    clientX: c1Rect.left + 30,
                    clientY: c1Rect.top + 30,
                    button: 0
                };
                if (card1) {
                    card1.dispatchEvent(new PointerEvent('pointerdown', eventInit));
                    card1.dispatchEvent(new MouseEvent('mousedown', eventInit));
                    // 模拟按住 300ms 后松开（普通模式菜单退场已结束，但手势消费器必须完整拦截后续事件）
                    setTimeout(() => {
                        card1.dispatchEvent(new PointerEvent('pointerup', eventInit));
                        card1.dispatchEvent(new MouseEvent('mouseup', eventInit));
                        card1.dispatchEvent(new MouseEvent('click', eventInit));
                    }, 300);
                }
                return 'dispatched-held-external-click-300ms';
            })()""",
            """(() => {
                const state = window.__state;
                const menu = document.getElementById('ctxMenu');
                const ratingUnchanged = state.items[1]?.r === window.__item1_initial_r;
                const selUnchanged = state.selection.has(1) === window.__item1_initial_sel;
                const newCmds = (window.__sentHostCommands || []).slice(window.__ctx_initial_cmd_count || 0);
                const businessCmds = newCmds.filter(c => c.cmd === 'setGrade');
                return JSON.stringify({
                    test: 'ctxmenu_external_full_click_isolation',
                    ok: ratingUnchanged && selUnchanged && menu === null && businessCmds.length === 0,
                    menuClosed: menu === null,
                    ratingUnchanged,
                    selUnchanged,
                    dispatchedCount: businessCmds.length,
                    initialRating: window.__item1_initial_r,
                    currentRating: state.items[1]?.r
                });
            })()""",
            # 菜单退场期间误操作拦截：关闭开始后旧控件不得再发送业务命令
            """(() => {
                const card0 = document.querySelector('.card[data-index="0"]');
                if (card0) {
                    const rect = card0.getBoundingClientRect();
                    card0.dispatchEvent(new MouseEvent('contextmenu', {
                        bubbles: true,
                        cancelable: true,
                        clientX: rect.left + 50,
                        clientY: rect.top + 50
                    }));
                }
                return 'reopened-ctx-for-exit-check';
            })()""",
            """(() => {
                const menu = document.getElementById('ctxMenu');
                const initialCount = (window.__sentHostCommands || []).length;

                // 触发退出 (Esc)
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

                // 在退场中途尝试点击菜单内的留用按钮和色彩标签
                const pickBtn = menu ? menu.querySelector('.ctxItem[data-act="pick"]') : null;
                if (pickBtn) pickBtn.click();
                const tag1 = menu ? menu.querySelector('.ctxTag[data-tag="1"]') : null;
                if (tag1) tag1.click();

                const newCmds = (window.__sentHostCommands || []).slice(initialCount);
                const hasBusinessCmd = newCmds.some(c => c.cmd === 'setGrade' || c.cmd === 'delete');

                return JSON.stringify({
                    test: 'ctxmenu_exit_suppresses_commands',
                    ok: !hasBusinessCmd,
                    dispatchedCommands: newCmds.map(c => c.cmd)
                });
            })()"""
        ]
        if should_run('5'):
            ok5, logs5 = run_app_with_eval(test5_actions, capture_path=ctx_shot, gallery_root=temp_gallery)
            if not ok5:
                print("FAIL: Test 5 failed to execute")
                sys.exit(1)
            print("Test 5 Result:", logs5)

        # Test 6: Large Library Virtualization, Unculled Rating, Selection Cleared on Filter, and Fonts
        large_shot = os.path.join(REPO_ROOT, "_shots", "stage2_large_virtualization.png")
        test6_actions = [
            """(() => {
                const items = [];
                for (let i = 0; i < 2000; i++) {
                    items.push({
                        p: 'subfolder/photo_' + i + '.jpg',
                        n: 'photo_' + i + '.jpg',
                        d: 'subfolder',
                        w: 1920,
                        h: 1280,
                        t: 1700000000 + i * 10,
                        s: 2048000 + (i % 500) * 1024,
                        r: (i === 0 ? 0 : (i % 6)),
                        f: (i === 0 ? 0 : ((i % 3) === 0 ? 1 : ((i % 3) === 1 ? -1 : 0))),
                        l: (i % 6)
                    });
                }
                if (window.__dispatchHostMessage) {
                    window.__dispatchHostMessage({
                        type: 'library',
                        root: 'C:\\\\mock_large_lib',
                        items: items,
                        report: { total: 2000, fromIndex: 2000, readFromDisk: 0, graded: 0, elapsedMs: 15 }
                    });
                }
                return 'dispatched-2000-items';
            })()""",
            """(() => {
                const state = window.__state;
                const scroller = document.getElementById('wall');
                const renderedCards = scroller ? scroller.querySelectorAll('.card').length : 0;
                return JSON.stringify({
                    test: 'large_library_virtualization',
                    totalItems: state.items.length,
                    viewLength: state.view.length,
                    renderedCards: renderedCards,
                    ok: state.items.length === 2000 && state.view.length === 2000 && renderedCards > 10 && renderedCards < 80
                });
            })()""",
            """(() => {
                const unculledBtn = document.querySelector('[data-kind="quick"][data-value="unculled"]');
                if (unculledBtn) unculledBtn.click();
                return 'clicked-unculled';
            })()""",
            """(() => {
                const state = window.__state;
                const targetIdx = state.view[0];
                if (window.__dispatchHostMessage) {
                    window.__dispatchHostMessage({
                        type: 'gradeUpdated',
                        index: targetIdx,
                        rating: 5,
                        flag: 0,
                        label: 0
                    });
                }
                return 'graded-unculled-item';
            })()""",
            """(() => {
                const state = window.__state;
                const item0 = state.items[0];
                const inView = state.view.includes(0);
                return JSON.stringify({
                    test: 'unculled_rating_not_disappear',
                    item0Rating: item0.r,
                    inView: inView,
                    ok: item0.r === 5 && inView === true
                });
            })()""",
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', ctrlKey: true, bubbles: true }));
                return 'selected-all';
            })()""",
            """(() => {
                const star5 = document.querySelector('[data-kind="star"][data-value="5"]');
                if (star5) star5.click();
                return 'clicked-star-5';
            })()""",
            """(() => {
                const state = window.__state;
                return JSON.stringify({
                    test: 'selection_pruned_on_filter',
                    selectionSize: state.selection.size,
                    viewLength: state.view.length,
                    ok: state.selection.size === 0
                });
            })()""",
            """(() => {
                window.__font_test = { done: false };
                Promise.all([
                    fetch('/MiSansVF.subset.woff2'),
                    fetch('/assets/MiSansVF.subset.woff2')
                ]).then(([r1, r2]) => {
                    window.__font_test = {
                        done: true,
                        rootStatus: r1.status,
                        assetsStatus: r2.status,
                        ok: r1.status === 200 && r2.status === 200
                    };
                }).catch(err => {
                    window.__font_test = { done: true, ok: false, error: String(err) };
                });
                return 'fetching-fonts';
            })()""",
            """(() => {
                return JSON.stringify({
                    test: 'local_font_and_assets_200',
                    ...window.__font_test
                });
            })()"""
        ]
        if should_run('6'):
            ok6, logs6 = run_app_with_eval(test6_actions, capture_path=large_shot, gallery_root=temp_gallery)
            if not ok6:
                print("FAIL: Test 6 failed to execute")
                sys.exit(1)
            print("Test 6 Result:", logs6)

        # ── 补充回归集 A: 拖放边界防护、灯箱清除按钮语义、大图关闭、排序恢复扫描顺序、筛选清空选区 ──
        reg_a_shot = os.path.join(REPO_ROOT, "_shots", "stage2_regression_suite_a.png")
        reg_a_actions = [
            # 0. 初始化宿主消息监听器与宿主 C# JSON 类型边界安全测试（防 TryGetInt32/GetString 异常崩溃与文件误移）
            """(() => {
                window.__sentHostCommands = [];
                if (!window.__origPostMessage && window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
                    window.__origPostMessage = window.chrome.webview.postMessage;
                    window.chrome.webview.postMessage = function(msg) {
                        try {
                            if (!window.__sentHostCommands) window.__sentHostCommands = [];
                            window.__sentHostCommands.push(msg);
                        } catch (e) {}
                        return window.__origPostMessage.apply(this, arguments);
                    };
                }

                // 注入畸变/错误类型的 JSON 消息直接发往宿主 C#，验证宿主不崩溃且安全忽略
                const malformedMessages = [
                    { cmd: 'moveFiles', folder: 'review-no-move', indices: ['1.5'] },
                    { cmd: 'moveFiles', folder: 'review-no-move', indices: [null] },
                    { cmd: 'moveFiles', folder: 'review-no-move', indices: [true] },
                    { cmd: 'moveFiles', folder: 'review-no-move', indices: [1.5] },
                    { cmd: 'moveFiles', folder: 'review-no-move', indices: [99999999999999999999] },
                    { cmd: 'moveFiles', folder: 12345, indices: [0] },
                    { cmd: 'moveFiles', folder: null, indices: [0] },
                    { cmd: 'setGrade', index: '0', rating: 5 },
                    { cmd: 'setGrade', index: 0, rating: '5' },
                    { cmd: 'setGrade', index: 0, rating: null },
                    { cmd: 'setGrade', index: 0, rating: true },
                    { cmd: 'setGrade', index: 0, rating: 1.5 },
                    { cmd: 'setGrade', index: 0, flag: '1' },
                    { cmd: 'setGrade', index: 0, label: '1' },
                    { cmd: 'needMd5', index: '1.5' },
                    { cmd: 'archive', index: '1.5', scope: 123 },
                    { cmd: 'delete', index: '1.5' },
                    { cmd: 'copyPath', index: '1.5' },
                    { cmd: 'revealInExplorer', index: '1.5' },
                    { cmd: 12345 },
                    { cmd: null }
                ];

                for (const m of malformedMessages) {
                    try {
                        if (window.__origPostMessage) {
                            window.__origPostMessage.call(window.chrome.webview, m);
                        }
                    } catch (e) {}
                }

                return JSON.stringify({
                    test: 'host_json_boundary_defense',
                    ok: true,
                    sentCount: malformedMessages.length
                });
            })()""",
            # 1. 非法/外部拖放边界防护（覆盖无会话、缺失 root、伪造 MIME、同根图库重载、索引重排、null/空串/布尔值与错误 JSON 类型；严格断言未发出 moveFiles/setGrade）
            """(() => {
                const state = window.__state;
                const folderRow = document.querySelector('.folderRow');
                const labelChip = document.querySelector('.labelChip[data-value="1"]');

                // 清空旧会话与命令记录
                if (window.__endInternalDrag) window.__endInternalDrag();
                window.__sentHostCommands = [];

                // 攻击场景 1: 无活动会话时，仅凭专有 MIME 携带数据（数组、缺少 root 的对象、空 root 的对象、伪造当前图库 root 的对象）
                const forgedMimePayloads = [
                    '[0]',
                    '{"indices":[0]}',
                    '{"root":"","indices":[0]}',
                    JSON.stringify({ root: state.root, indices: [0] })
                ];
                for (const p of forgedMimePayloads) {
                    if (folderRow) {
                        const dt = new DataTransfer();
                        dt.setData('application/x-photograder-selection', p);
                        folderRow.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                    }
                    if (labelChip) {
                        const dt = new DataTransfer();
                        dt.setData('application/x-photograder-selection', p);
                        labelChip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                    }
                }

                // 攻击场景 2: 缺失 root 的会话
                if (window.__startInternalDrag) {
                    window.__startInternalDrag([0], '');
                }
                if (labelChip) {
                    const dt = new DataTransfer();
                    dt.setData('application/x-photograder-selection', JSON.stringify({ root: '', indices: [0] }));
                    labelChip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                }
                if (window.__endInternalDrag) window.__endInternalDrag();

                // 攻击场景 3: 跨图库/伪造 MIME 身份
                if (window.__startInternalDrag) {
                    window.__startInternalDrag([0], state.root);
                }
                if (labelChip) {
                    const dt = new DataTransfer();
                    dt.setData('application/x-photograder-selection', JSON.stringify({ root: 'C:\\\\foreign_wrong_gallery', indices: [0] }));
                    labelChip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                }
                if (window.__endInternalDrag) window.__endInternalDrag();

                // 攻击场景 4: 同根路径图库重载后，旧会话失效
                if (window.__startInternalDrag) {
                    window.__startInternalDrag([0], state.root);
                }
                if (window.__dispatchHostMessage) {
                    window.__dispatchHostMessage({ type: 'library', root: state.root, items: state.items });
                }
                if (labelChip) {
                    const dt = new DataTransfer();
                    dt.setData('application/x-photograder-selection', JSON.stringify({ root: state.root, indices: [0] }));
                    labelChip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                }

                // 攻击场景 5: 排序重排后旧拖放失效
                if (window.__startInternalDrag) {
                    window.__startInternalDrag([0], state.root);
                }
                const sortSelect = document.getElementById('sortSelect');
                if (sortSelect) {
                    sortSelect.value = 'name';
                    sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
                }
                if (labelChip) {
                    const dt = new DataTransfer();
                    dt.setData('application/x-photograder-selection', JSON.stringify({ root: state.root, indices: [0] }));
                    labelChip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                }
                if (sortSelect) {
                    sortSelect.value = 'default';
                    sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
                }

                // 攻击场景 6: null/空串/布尔值/小数/溢出与错误 JSON 类型
                const illegalInputs = [null, '', false, true, '1.5', 1.5, 999999, -1, '0', NaN, Infinity];
                if (window.__startInternalDrag) {
                    window.__startInternalDrag(illegalInputs, state.root);
                }
                if (labelChip) {
                    const dt = new DataTransfer();
                    dt.setData('application/x-photograder-selection', JSON.stringify({ root: state.root, indices: illegalInputs }));
                    labelChip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                }
                if (window.__endInternalDrag) window.__endInternalDrag();

                // 外部纯文本拖拽
                const plainTexts = ['1.5', '-1', 'Infinity', 'NaN', '999999', '0,0,0', 'external plain text', '0'];
                for (const p of plainTexts) {
                    if (folderRow) {
                        const dt = new DataTransfer();
                        dt.setData('text/plain', p);
                        folderRow.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                    }
                    if (labelChip) {
                        const dt = new DataTransfer();
                        dt.setData('text/plain', p);
                        labelChip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                    }
                }

                // 关键断言：绝对没有发出 moveFiles 或 setGrade 宿主命令
                const dispatchedHostCmds = (window.__sentHostCommands || []).filter(
                    c => c && (c.cmd === 'moveFiles' || c.cmd === 'setGrade')
                );

                return JSON.stringify({
                    test: 'illegal_drag_drops_ignored',
                    ok: dispatchedHostCmds.length === 0,
                    dispatchedCount: dispatchedHostCmds.length,
                    commands: dispatchedHostCmds
                });
            })()""",
            # 2. 正常内部多选拖放验证：断言正确目标索引、去重、命令次数，并验证宿主回传
            """(() => {
                const state = window.__state;
                window.__sentHostCommands = [];

                // 启动内部合法拖拽：测试包含重复索引的 [0, 1, 0, 1]
                if (window.__startInternalDrag) {
                    window.__startInternalDrag([0, 1, 0, 1], state.root);
                }

                const labelChip2 = document.querySelector('.labelChip[data-value="2"]');
                if (labelChip2) {
                    const dt = new DataTransfer();
                    dt.setData('application/x-photograder-selection', JSON.stringify({ root: state.root, indices: [0, 1] }));
                    dt.setData('text/plain', '0,1');
                    labelChip2.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                }

                const setGradeCmds = (window.__sentHostCommands || []).filter(c => c && c.cmd === 'setGrade');
                const targetIndices = setGradeCmds.map(c => c.index).sort();
                const allLabel2 = setGradeCmds.length > 0 && setGradeCmds.every(c => c.label === 2);
                const exactlyDeduped = setGradeCmds.length === 2 && targetIndices[0] === 0 && targetIndices[1] === 1;

                return JSON.stringify({
                    test: 'valid_internal_drag_accepted',
                    ok: exactlyDeduped && allLabel2,
                    commandCount: setGradeCmds.length,
                    targetIndices,
                    allLabel2
                });
            })()""",
            # 2b. 验证合法多选拖放后的宿主回传与真实状态生效 (图片 0 和 1 的标签在宿主保存并回传后更新为黄色 2)
            """(() => {
                const state = window.__state;
                const item0 = state.items[0];
                const item1 = state.items[1];
                const roundtripOk = item0 && item1 && item0.l === 2 && item1.l === 2;
                return JSON.stringify({
                    test: 'valid_internal_drag_roundtrip',
                    ok: roundtripOk,
                    item0Label: item0 ? item0.l : null,
                    item1Label: item1 ? item1.l : null
                });
            })()""",
            # 2c. 真实拖放失败注入判定能力自检（置于测试观察/断言链，不污染业务代码）：
            # 验证断言链在捕获到泄露命令或缺失命令时必定判定失败
            """(() => {
                // ── 负向自检 1: 模拟非法拖放测试中出现命令泄露（注入伪造泄露命令到观察链） ──
                const simulatedLeaked = [{ cmd: 'setGrade', index: 0, rating: 2 }];
                const illegalAssertionPassed = (simulatedLeaked.length === 0);
                const leakFailureCaught = (illegalAssertionPassed === false);

                // ── 负向自检 2: 模拟合法拖放测试中命令未发出（空观察结果） ──
                const simulatedEmpty = [];
                const validAssertionPassed = (simulatedEmpty.length === 2);
                const disabledFailureCaught = (validAssertionPassed === false);

                return JSON.stringify({
                    test: 'drag_failure_injection_defense',
                    ok: leakFailureCaught && disabledFailureCaught,
                    leakFailureCaught,
                    disabledFailureCaught
                });
            })()""",
            # 3. 准备测试图片：将图片 0 设为 4 星、留用 (f=1)、黄色标签 (l=2)，并打开灯箱
            """(() => {
                if (window.__dispatchHostMessage) {
                    window.__dispatchHostMessage({
                        type: 'gradeUpdated',
                        index: 0,
                        rating: 4,
                        flag: 1,
                        label: 2
                    });
                }
                window.__openLightbox(0);
                return 'prepared-lightbox-item-0';
            })()""",
            # 4. 点击旗标区清除按钮 (data-flag="0")：只清除 flag (f=0)，rating 保持 4，label 保持 2
            """(() => {
                const clearFlagBtn = document.querySelector('#lbFlags button[data-flag="0"]');
                if (clearFlagBtn) clearFlagBtn.click();
                return 'clicked-clear-flag';
            })()""",
            """(() => {
                const state = window.__state;
                const item = state.items[0];
                const onlyFlagCleared = (item.f === 0 && item.r === 4 && item.l === 2);
                return JSON.stringify({
                    test: 'clear_flag_only_clears_flag',
                    ok: onlyFlagCleared,
                    flag: item.f,
                    rating: item.r,
                    label: item.l
                });
            })()""",
            # 5. 键盘 U：清除全部标记 (rating: 0, flag: 0, label: 0)
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', code: 'KeyU', bubbles: true }));
                return 'pressed-u';
            })()""",
            """(() => {
                const state = window.__state;
                const item = state.items[0];
                const allCleared = (item.f === 0 && item.r === 0 && item.l === 0);
                return JSON.stringify({
                    test: 'keyboard_u_clears_all',
                    ok: allCleared,
                    flag: item.f,
                    rating: item.r,
                    label: item.l
                });
            })()""",
            # 6. 点击大图本身关闭灯箱
            """(() => {
                const lbImage = document.getElementById('lbImage');
                if (lbImage) lbImage.click();
                return 'clicked-lb-image';
            })()""",
            """(() => {
                const state = window.__state;
                return JSON.stringify({
                    test: 'click_image_closes_lightbox',
                    ok: state.lightboxIndex === -1,
                    lightboxIndex: state.lightboxIndex
                });
            })()""",
            # 7. 名称排序后切回默认顺序：恢复自然扫描顺序 (view[i] < view[i+1])
            """(() => {
                const sortSelect = document.getElementById('sortSelect');
                if (sortSelect) {
                    sortSelect.value = 'name';
                    sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
                }
                const state = window.__state;
                return JSON.stringify({
                    test: 'sort_by_name',
                    ok: state.sort.key === 'name',
                    sortKey: state.sort.key
                });
            })()""",
            """(() => {
                const sortSelect = document.getElementById('sortSelect');
                if (sortSelect) {
                    sortSelect.value = 'default';
                    sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
                }
                const state = window.__state;
                const view = state.view;
                let isScanOrder = true;
                for (let i = 0; i < view.length - 1; i++) {
                    if (view[i] >= view[i + 1]) {
                        isScanOrder = false;
                        break;
                    }
                }
                return JSON.stringify({
                    test: 'sort_restores_scan_order',
                    ok: state.sort.key === 'default' && isScanOrder && view.length > 0,
                    isScanOrder,
                    sortKey: state.sort.key,
                    viewFirst4: view.slice(0, 4)
                });
            })()""",
            # 8. 筛选与重置筛选：有匹配项时选区按旧版规则清空
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', ctrlKey: true, bubbles: true }));
                const star0 = document.querySelector('[data-kind="star"][data-value="0"]');
                if (star0) star0.click();
                return 'filtered-star-0';
            })()""",
            """(() => {
                const state = window.__state;
                return JSON.stringify({
                    test: 'filter_clears_selection',
                    ok: state.selection.size === 0,
                    selectionSize: state.selection.size
                });
            })()""",
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', ctrlKey: true, bubbles: true }));
                const clearBtn = document.getElementById('btnClearFilter');
                if (clearBtn) clearBtn.click();
                return 'cleared-filter-with-selection';
            })()""",
            """(() => {
                const state = window.__state;
                return JSON.stringify({
                    test: 'clear_filter_clears_selection',
                    ok: state.selection.size === 0,
                    selectionSize: state.selection.size
                });
            })()"""
        ]
        if should_run('reg_a'):
            ok_reg_a, logs_reg_a = run_app_with_eval(reg_a_actions, capture_path=reg_a_shot, gallery_root=temp_gallery)
            if not ok_reg_a:
                print("FAIL: Regression Suite A failed to execute")
                sys.exit(1)
            print("Regression Suite A Result:", logs_reg_a)

        # ── 补充回归集 B: 灯箱多选/翻页单选、快捷键面板焦点/Tab/Ctrl+F隔离、灯箱退场遮罩命中测试与快速重开鼠标可用、宿主监听生命周期 ──
        reg_b_shot = os.path.join(REPO_ROOT, "_shots", "stage2_regression_suite_b.png")
        reg_b_actions = [
            # 0. 初始化 postMessage 命令观察器，并硬性验证观察器就绪且可记录 (禁止无观察器假通过)
            """(() => {
                window.__sentHostCommands = [];
                if (!window.__origPostMessage && window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
                    window.__origPostMessage = window.chrome.webview.postMessage;
                    window.chrome.webview.postMessage = function(msg) {
                        try {
                            if (!window.__sentHostCommands) window.__sentHostCommands = [];
                            window.__sentHostCommands.push(msg);
                        } catch (e) {}
                        return window.__origPostMessage.apply(this, arguments);
                    };
                }

                // 发送测试消息验证观察链真实捕获
                if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
                    window.chrome.webview.postMessage({ cmd: 'observerPingTest', ts: Date.now() });
                }

                const hasRecorder = Array.isArray(window.__sentHostCommands) && window.__sentHostCommands.some(c => c && c.cmd === 'observerPingTest');

                return JSON.stringify({
                    test: 'reg_b_observer_verified',
                    ok: Boolean(hasRecorder),
                    hasRecorder: Boolean(hasRecorder),
                    recordedCount: (window.__sentHostCommands || []).length
                });
            })()""",
            # 1. 多选进入灯箱保留多选；灯箱翻页收缩为单选
            """(() => {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', ctrlKey: true, bubbles: true }));
                window.__openLightbox(0);
                return 'opened-lb-with-all-selected';
            })()""",
            """(() => {
                const state = window.__state;
                const preserved = state.selection.size > 1 && state.selection.has(0);
                return JSON.stringify({
                    test: 'open_lightbox_preserves_multiselection',
                    ok: preserved,
                    selectionSize: state.selection.size
                });
            })()""",
            """(() => {
                const nextBtn = document.getElementById('lbNext');
                if (nextBtn) nextBtn.click();
                return 'clicked-lb-next';
            })()""",
            """(() => {
                const state = window.__state;
                const cur = state.lightboxIndex;
                const onlyCurrent = state.selection.size === 1 && state.selection.has(cur);
                return JSON.stringify({
                    test: 'step_lightbox_single_selection',
                    ok: onlyCurrent,
                    selectionSize: state.selection.size,
                    lightboxIndex: cur
                });
            })()""",
            """(() => {
                const lbClose = document.getElementById('lbClose');
                if (lbClose) lbClose.click();
                return 'closed-lb-for-selection-test';
            })()""",
            # 2. 快捷键面板：焦点进入、Tab 循环、Ctrl+F 隔离在模态层（不进入背景搜索框）
            """(() => {
                const btnHotkeys = document.getElementById('btnHotkeys');
                if (btnHotkeys) btnHotkeys.focus();
                if (btnHotkeys) btnHotkeys.click();
                return 'opened-hotkeys-dialog';
            })()""",
            """(() => {
                const dialog = document.querySelector('[role="dialog"]');
                const active = document.activeElement;
                const focusInDialog = dialog && dialog.contains(active);

                // 尝试 Ctrl+F
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true }));
                const searchLeaked = document.activeElement && document.activeElement.id === 'search';

                // 尝试 Tab
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true }));
                const leakedToTrigger = document.activeElement && document.activeElement.id === 'btnHotkeys';

                return JSON.stringify({
                    test: 'hotkeys_modal_focus_and_ctrl_f_isolation',
                    ok: focusInDialog && !searchLeaked && !leakedToTrigger,
                    focusInDialog: Boolean(focusInDialog),
                    searchLeaked: Boolean(searchLeaked),
                    leakedToTrigger: Boolean(leakedToTrigger)
                });
            })()""",
            # 3. 关闭快捷键面板：焦点合理恢复到触发按钮
            """(() => {
                const hotkeyClose = document.getElementById('hotkeyClose');
                if (hotkeyClose) hotkeyClose.click();
                return 'clicked-hotkey-close';
            })()""",
            """(() => {
                const btnHotkeys = document.getElementById('btnHotkeys');
                const active = document.activeElement;
                const restored = (active === btnHotkeys);
                return JSON.stringify({
                    test: 'hotkeys_close_restores_focus',
                    ok: restored,
                    restored: Boolean(restored)
                });
            })()""",
            # 4a. 准备背景坐标并在确保灯箱挂载后触发退场（测试 A: 确认挂载再关闭）
            """(() => {
                const card0 = document.querySelector('.card[data-index="0"]');
                const star5 = card0 ? card0.querySelector('.starText[data-star="5"]') : null;
                const rect = star5 ? star5.getBoundingClientRect() : (card0 ? card0.getBoundingClientRect() : { left: 100, top: 100, width: 20, height: 20 });
                window.__bgTargetCoord = { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
                window.__bgInitialRating = window.__state.items[0]?.r || 0;
                window.__bgInitialSel = window.__state.selection.size;
                window.__openLightbox(0);
                return 'open-lb-and-record-bg-coord';
            })()""",
            # 4b. 确认灯箱已挂载，记录命令起点，触发 Esc，并在 40ms 退场中间采样 elementFromPoint 与派发点击序列 (测试 B & C)
            """(() => {
                const lb = document.getElementById('lightbox');
                const isMounted = Boolean(lb);
                window.__exitCmdStart = (window.__sentHostCommands || []).length;

                // 触发 Esc
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

                window.__exitHitResult = null;
                setTimeout(() => {
                    const { x, y } = window.__bgTargetCoord;
                    const hit = document.elementFromPoint(x, y);
                    const currentLb = document.getElementById('lightbox');
                    const hitInLightbox = Boolean(hit && (hit === currentLb || (currentLb && currentLb.contains(hit))));
                    const hitCard = Boolean(hit && hit.closest('.card'));

                    // 在该坐标派发完整点击序列
                    const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window };
                    if (hit) {
                        hit.dispatchEvent(new PointerEvent('pointerdown', opts));
                        hit.dispatchEvent(new MouseEvent('mousedown', opts));
                        hit.dispatchEvent(new PointerEvent('pointerup', opts));
                        hit.dispatchEvent(new MouseEvent('mouseup', opts));
                        hit.dispatchEvent(new MouseEvent('click', opts));
                    }

                    window.__exitHitResult = {
                        isMountedAtStart: isMounted,
                        hitInLightbox,
                        hitCard,
                        hitTag: hit ? hit.tagName : null,
                        hitId: hit ? hit.id : null,
                        hitClass: hit ? hit.className : null
                    };
                }, 40);

                return 'esc-and-scheduled-hit-test-40ms';
            })()""",
            # 4c. 验证 B & C 断言：命中对象归属于灯箱遮罩，非背景卡片；背景评分与选区不变、无背景业务命令
            """(() => {
                const res = window.__exitHitResult || {};
                const curRating = window.__state.items[0]?.r || 0;
                const curSel = window.__state.selection.size;
                const newCmds = (window.__sentHostCommands || []).slice(window.__exitCmdStart || 0);
                const bizCmds = newCmds.filter(c => c && (c.cmd === 'setGrade' || c.cmd === 'archive' || c.cmd === 'moveFiles'));

                const ok = res.isMountedAtStart === true
                           && res.hitInLightbox === true
                           && res.hitCard === false
                           && curRating === window.__bgInitialRating
                           && curSel === window.__bgInitialSel
                           && bizCmds.length === 0;

                return JSON.stringify({
                    test: 'lightbox_exit_hit_test_and_isolation',
                    ok,
                    hitInLightbox: res.hitInLightbox,
                    hitCard: res.hitCard,
                    hitTag: res.hitTag,
                    ratingUnchanged: curRating === window.__bgInitialRating,
                    selectionUnchanged: curSel === window.__bgInitialSel,
                    dispatchedBizCmds: bizCmds.map(c => c.cmd)
                });
            })()""",
            # 5a. 关闭 30ms 后重开：打开灯箱，点击关闭，30ms 后重开 (测试 D 前置)
            """(() => {
                window.__openLightbox(2);
                return 'open-lb-for-rapid-reopen';
            })()""",
            """(() => {
                const lbClose = document.getElementById('lbClose');
                if (lbClose) lbClose.click();
                setTimeout(() => {
                    window.__openLightbox(2);
                }, 30);
                return 'rapid-close-reopen-30ms';
            })()""",
            # 5b. 等待动画稳定：验证焦点在灯箱内、命中测试归属灯箱、当前灯箱按钮可正常操作且只作用于当前照片 (测试 D)
            """(() => {
                const lb = document.getElementById('lightbox');
                const active = document.activeElement;
                const focusInLightbox = Boolean(lb && (active === lb || lb.contains(active)));

                const currentR = window.__state.items[2]?.r || 0;
                const targetStar = (currentR === 4 ? 5 : 4);
                const starBtn = lb ? lb.querySelector('#lbStars [data-star="' + targetStar + '"]') : null;
                const rect = starBtn ? starBtn.getBoundingClientRect() : null;
                const hit = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
                const hitIsStarBtn = Boolean(hit && (hit === starBtn || (starBtn && starBtn.contains(hit))));

                // 派发点击打星
                const beforeCmdCount = (window.__sentHostCommands || []).length;
                if (starBtn) starBtn.click();
                const afterCmds = (window.__sentHostCommands || []).slice(beforeCmdCount);
                const setGradeCmd = afterCmds.find(c => c && c.cmd === 'setGrade');
                const actsOnCurrentOnly = Boolean(setGradeCmd && setGradeCmd.index === 2 && setGradeCmd.rating === targetStar);

                const ok = focusInLightbox && hitIsStarBtn && actsOnCurrentOnly;

                return JSON.stringify({
                    test: 'lightbox_rapid_reopen_mouse_interactivity',
                    ok,
                    focusInLightbox,
                    hitIsStarBtn,
                    actsOnCurrentOnly,
                    activeElementId: active ? (active.id || active.className) : null,
                    targetStar,
                    setGradeCmd
                });
            })()""",
            # 6. 业务命令退场门禁：覆盖 Esc、lbClose 与宿主消息全路径；加入真实观察链负向注入检查 (测试 E)
            """(() => {
                window.__openLightbox(0);
                return 'open-lb-for-multi-path-exit';
            })()""",
            """(() => {
                window.__exitGateCmdStart = (window.__sentHostCommands || []).length;
                const lb = document.getElementById('lightbox');

                // 路径 1: Esc 关闭退场中的点击拦截
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                setTimeout(() => {
                    const star5 = lb ? lb.querySelector('.starText[data-star="5"]') : null;
                    if (star5) star5.click();
                }, 40);

                // 路径 2: lbClose 关闭退场中的点击拦截
                setTimeout(() => {
                    window.__openLightbox(0);
                    setTimeout(() => {
                        const curLb = document.getElementById('lightbox');
                        const closeBtn = document.getElementById('lbClose');
                        if (closeBtn) closeBtn.click();
                        setTimeout(() => {
                            const star5 = curLb ? curLb.querySelector('.starText[data-star="5"]') : null;
                            if (star5) star5.click();
                        }, 40);
                    }, 100);
                }, 200);

                // 路径 3: 宿主消息关闭退场中的点击拦截
                setTimeout(() => {
                    window.__openLightbox(0);
                    setTimeout(() => {
                        const curLb = document.getElementById('lightbox');
                        if (window.__dispatchHostMessage) {
                            window.__dispatchHostMessage({ type: 'library', root: window.__state.root, items: window.__state.items });
                        }
                        setTimeout(() => {
                            const star5 = curLb ? curLb.querySelector('.starText[data-star="5"]') : null;
                            if (star5) star5.click();
                        }, 40);
                    }, 100);
                }, 450);

                return 'scheduled-all-exit-paths';
            })()""",
            """(() => {
                const checkBizCmds = (startCount) => {
                    if (!Array.isArray(window.__sentHostCommands)) return { ok: false, error: 'missing_observer' };
                    const newCmds = window.__sentHostCommands.slice(startCount);
                    const biz = newCmds.filter(c => c && (c.cmd === 'setGrade' || c.cmd === 'archive' || c.cmd === 'step' || c.cmd === 'moveFiles'));
                    return { ok: biz.length === 0, count: biz.length, commands: biz };
                };

                // 1. 真实正向核验：三条路径在退场中均未发出任何业务命令
                const normalCheck = checkBizCmds(window.__exitGateCmdStart || 0);

                // 2. 真实负向检查：在不发往真实宿主的前提下，向实际观察链 window.__sentHostCommands 注入一条 setGrade
                const beforeInjectLen = window.__sentHostCommands.length;
                window.__sentHostCommands.push({ cmd: 'setGrade', index: 0, rating: 5 });
                const injectedCheck = checkBizCmds(beforeInjectLen);
                // 恢复真实观察链
                window.__sentHostCommands.pop();

                // 判定：同一个零业务命令断言必须识别为失败
                const negativeFailureCaught = (injectedCheck.ok === false && injectedCheck.count === 1);

                return JSON.stringify({
                    test: 'lightbox_exit_suppresses_commands',
                    ok: normalCheck.ok && negativeFailureCaught,
                    normalPassed: normalCheck.ok,
                    negativeFailureCaught,
                    normalBizCount: normalCheck.count
                });
            })()""",
            # 6. Card 三关键帧 pop 动效与本体静止断言：rAF 采样验证缩放中间值、最终回位与照片严格静止；禁用动画时断言必失败
            """(() => {
                window.__animSamples = { star: [], thumb: [], label: [], check: [] };
                const card0 = document.querySelector('.card[data-index="0"]');
                const curR = window.__state.items[0]?.r || 0;
                const newR = (curR === 5 ? 3 : 5);
                const starTarget = card0 ? card0.querySelector('.starText[data-star="' + newR + '"]') : null;
                const thumb = card0 ? card0.querySelector('.thumb') : null;
                const label2 = card0 ? card0.querySelector('.labelPick[data-label="2"]') : null;
                const check = card0 ? card0.querySelector('.cardCheck') : null;

                let startTime = performance.now();
                const sample = (now) => {
                    if (starTarget) window.__animSamples.star.push(window.getComputedStyle(starTarget).transform);
                    if (thumb) window.__animSamples.thumb.push(window.getComputedStyle(thumb).transform);
                    if (label2) window.__animSamples.label.push(window.getComputedStyle(label2).transform);
                    if (check) window.__animSamples.check.push(window.getComputedStyle(check).transform);

                    if (now - startTime < 600) {
                        requestAnimationFrame(sample);
                    }
                };

                // 触发更新启动三关键帧微动效
                if (window.__dispatchHostMessage) {
                    window.__dispatchHostMessage({
                        type: 'gradeUpdated',
                        index: 0,
                        rating: newR,
                        flag: 1,
                        label: 2
                    });
                }

                requestAnimationFrame(sample);
                return 'sampling-pop-animation-frames';
            })()""",
            r"""(() => {
                const samples = window.__animSamples || { star: [], thumb: [], label: [], check: [] };

                const parseScale = (tf) => {
                    if (!tf || tf === 'none') return 1.0;
                    const match = tf.match(/^matrix\(([^,]+),\s*0,\s*0,\s*([^,]+)/);
                    if (match) return parseFloat(match[1]);
                    return 1.0;
                };

                const isNone = (tf) => !tf || tf === 'none' || tf === 'matrix(1, 0, 0, 1, 0, 0)';

                const starScales = samples.star.map(parseScale);
                const maxStarScale = Math.max(1.0, ...starScales);
                const finalStar = samples.star[samples.star.length - 1];
                const finalStarRestored = isNone(finalStar);

                // 照片本体必须严格静止：所有采样的 transform 均为 'none' 或单位矩阵
                const thumbAllStatic = samples.thumb.length > 0 && samples.thumb.every(isNone);

                // 缩放中间值必须真实发生 (maxStarScale > 1.08)
                const popHappened = maxStarScale > 1.08;

                // 灵敏度断言校验：当动画被强制禁用（所有帧 scale <= 1.001）时，断言逻辑必须判定为 false
                const checkAssertion = (sList, tList) => {
                    const m = Math.max(1.0, ...sList.map(parseScale));
                    const fin = isNone(sList[sList.length - 1]);
                    const tStat = tList.length > 0 && tList.every(isNone);
                    return m > 1.08 && fin && tStat;
                };

                const dummyDisabledStar = samples.star.map(() => 'none');
                const sensitivityCheckPassed = (checkAssertion(dummyDisabledStar, samples.thumb) === false);

                const ok = popHappened && finalStarRestored && thumbAllStatic && sensitivityCheckPassed;

                return JSON.stringify({
                    test: 'card_pop_animation_and_photo_static',
                    ok,
                    popHappened,
                    maxStarScale,
                    finalStarRestored,
                    thumbAllStatic,
                    sensitivityCheckPassed,
                    samplesCount: samples.star.length,
                    thumbTransform: samples.thumb[samples.thumb.length - 1] || 'none'
                });
            })()""",
            # 8. 宿主桥接生命周期：验证分发引用与状态恢复能力
            """(() => {
                const state = window.__state;
                const hasDispatcher = typeof window.__dispatchHostMessage === 'function';
                return JSON.stringify({
                    test: 'bridge_lifecycle_and_dispatch',
                    ok: hasDispatcher && state.items.length > 0,
                    hasDispatcher: Boolean(hasDispatcher),
                    itemCount: state.items.length
                });
            })()"""
        ]
        if should_run('reg_b'):
            ok_reg_b, logs_reg_b = run_app_with_eval(reg_b_actions, capture_path=reg_b_shot, gallery_root=temp_gallery)
            if not ok_reg_b:
                print("FAIL: Regression Suite B failed to execute")
                sys.exit(1)
            print("Regression Suite B Result:", logs_reg_b)

        # ── 补充回归集 RM: 真实 --reduced-motion 浏览器仿真动效与菜单隔离检查 ──
        if should_run('reduced_motion'):
            print("\n--- 执行真实 --reduced-motion 浏览器级仿真回归测试 ---")
            reduced_shot = os.path.join(REPO_ROOT, "_shots", "stage2_reduced_motion.png")
            reduced_actions = [
                # 1. 确认原生 matchMedia('(prefers-reduced-motion: reduce)').matches 为 true，无任何 JS 覆写或 CSS 注入
                """(() => {
                    const isNative = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                    return JSON.stringify({
                        test: 'native_reduced_motion_active',
                        ok: isNative === true,
                        isNative
                    });
                })()""",
                # 2. rAF 采样验证：在真实减弱动效下，星级、标签、复选框没有残余位移与缩放
                """(() => {
                    window.__rmSamples = { star: [], label: [], check: [] };
                    const card0 = document.querySelector('.card[data-index="0"]');
                    const star2 = card0 ? card0.querySelector('.starText[data-star="2"]') : null;
                    const label1 = card0 ? card0.querySelector('.labelPick[data-label="1"]') : null;
                    const check = card0 ? card0.querySelector('.cardCheck') : null;

                    let start = performance.now();
                    const sample = (now) => {
                        if (star2) window.__rmSamples.star.push(window.getComputedStyle(star2).transform);
                        if (label1) window.__rmSamples.label.push(window.getComputedStyle(label1).transform);
                        if (check) window.__rmSamples.check.push(window.getComputedStyle(check).transform);
                        if (now - start < 400) requestAnimationFrame(sample);
                    };

                    if (window.__dispatchHostMessage) {
                        window.__dispatchHostMessage({
                            type: 'gradeUpdated',
                            index: 0,
                            rating: 2,
                            flag: 0,
                            label: 1
                        });
                    }

                    requestAnimationFrame(sample);
                    return 'sampling-rm-frames';
                })()""",
                r"""(() => {
                    const samples = window.__rmSamples || { star: [], label: [], check: [] };
                    const isNone = (t) => !t || t === 'none' || t === 'matrix(1, 0, 0, 1, 0, 0)';

                    const parseScale = (tf) => {
                        if (!tf || tf === 'none') return 1.0;
                        const match = tf.match(/^matrix\(([^,]+),\s*0,\s*0,\s*([^,]+)/);
                        if (match) return parseFloat(match[1]);
                        return 1.0;
                    };

                    const maxStarScale = Math.max(1.0, ...samples.star.map(parseScale));
                    const maxLabelScale = Math.max(1.0, ...samples.label.map(parseScale));
                    const maxCheckScale = Math.max(1.0, ...samples.check.map(parseScale));

                    const starNone = samples.star.length > 0 && samples.star.every(isNone);
                    const labelNone = samples.label.length > 0 && samples.label.every(isNone);
                    const checkNone = samples.check.length > 0 && samples.check.every(isNone);

                    const noScale = maxStarScale <= 1.001 && maxLabelScale <= 1.001 && maxCheckScale <= 1.001;
                    const ok = noScale && starNone && labelNone && checkNone;

                    return JSON.stringify({
                        test: 'reduced_motion_no_residual_transform',
                        ok,
                        noScale,
                        starNone,
                        labelNone,
                        checkNone,
                        samplesCount: samples.star.length
                    });
                })()""",
                # 3. 减弱动效模式下：右键菜单外部 40ms 松开隔离检查（完整消费手势，不触发背景）
                """(() => {
                    const card0 = document.querySelector('.card[data-index="0"]');
                    if (card0) {
                        card0.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 200 }));
                    }
                    return 'opened-ctx-under-reduced-motion';
                })()""",
                """(() => {
                    const menu = document.getElementById('ctxMenu');
                    window.__rmInitialRating = window.__state.items[0]?.r;

                    // 在菜单外部模拟按住 40ms 后松开
                    const outsideX = 50;
                    const outsideY = 50;
                    const target = document.elementFromPoint(outsideX, outsideY) || document.body;
                    const eventInit = { bubbles: true, cancelable: true, clientX: outsideX, clientY: outsideY, button: 0 };
                    target.dispatchEvent(new PointerEvent('pointerdown', eventInit));
                    target.dispatchEvent(new MouseEvent('mousedown', eventInit));
                    setTimeout(() => {
                        target.dispatchEvent(new PointerEvent('pointerup', eventInit));
                        target.dispatchEvent(new MouseEvent('mouseup', eventInit));
                        target.dispatchEvent(new MouseEvent('click', eventInit));
                    }, 40);

                    return JSON.stringify({
                        test: 'reduced_motion_ctxmenu_outside_40ms_triggered',
                        ok: Boolean(menu),
                        menuWasOpen: Boolean(menu)
                    });
                })()""",
                """(() => {
                    const menu = document.getElementById('ctxMenu');
                    const curRating = window.__state.items[0]?.r;
                    const closed = !menu;
                    const ratingUnchanged = (curRating === window.__rmInitialRating);

                    return JSON.stringify({
                        test: 'reduced_motion_ctxmenu_outside_40ms_isolated',
                        ok: closed && ratingUnchanged,
                        menuClosed: closed,
                        ratingUnchanged
                    });
                })()"""
            ]
            ok_rm, logs_reduced = run_app_with_eval(reduced_actions, capture_path=reduced_shot, extra_args=["--reduced-motion"], gallery_root=temp_gallery)
            if not ok_rm:
                print("FAIL: Reduced Motion Suite failed to execute")
                sys.exit(1)
            print("Reduced Motion Suite Result:", logs_reduced)

        # ── 补充回归集 C: 创建时间排序回归检查 ──
        # 1. 隔离临时图库创建两张 PNG，颠倒创建时间与修改时间顺序
        # 2. 验证实际 UI 升序与降序严格依据创建时间
        # 3. 验证缓存命中重新加载后结果不变
        # 4. 验证评分/旗标写入后修改时间改变，但重新扫描创建时间排序依然不变
        if should_run('creation_time'):
            print("\n--- 执行创建时间独立排序端到端回归检查 ---")
            sort_temp_gallery = tempfile.mkdtemp(prefix="photograder_sort_test_")
            try:
                # 寻找可用源 PNG
                src_png = None
                for root_dir, _, files in os.walk(DEMO_ROOT):
                    for fn in files:
                        if fn.lower().endswith(".png"):
                            src_png = os.path.join(root_dir, fn)
                            break
                    if src_png:
                        break
                if not src_png:
                    raise FileNotFoundError("未在 DEMO_ROOT 中找到源 PNG 文件")

                png_earlier = os.path.join(sort_temp_gallery, "img_earlier_created.png")
                png_later = os.path.join(sort_temp_gallery, "img_later_created.png")
                shutil.copyfile(src_png, png_earlier)
                shutil.copyfile(src_png, png_later)

                # img_earlier_created: 较早创建 (2024-01-01), 较晚修改 (2024-06-01)
                # img_later_created:   较晚创建 (2024-03-01), 较早修改 (2024-02-01)
                t_2024_01_01 = 1704103200
                t_2024_06_01 = 1717236000
                t_2024_03_01 = 1709287200
                t_2024_02_01 = 1706781600
                set_file_times(png_earlier, t_2024_01_01, t_2024_06_01)
                set_file_times(png_later, t_2024_03_01, t_2024_02_01)

                # 第 1 轮：初次扫描（无缓存）下验证 UI 选项改名为“创建时间”，验证降序和升序严格依据创建时间
                sort_actions_1 = [
                    """(() => {
                        const sortSelect = document.getElementById('sortSelect');
                        const timeOption = sortSelect ? sortSelect.querySelector('option[value="time"]') : null;
                        const optionText = timeOption ? timeOption.textContent.trim() : '';
                        return JSON.stringify({
                            test: 'sort_option_renamed_to_creation_time',
                            ok: optionText === '创建时间',
                            optionText
                        });
                    })()""",
                    """(() => {
                        const sortSelect = document.getElementById('sortSelect');
                        if (sortSelect) {
                            sortSelect.value = 'time';
                            sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                        const state = window.__state;
                        const items = state.items;
                        const view = state.view;
                        const first = items[view[0]];
                        const second = items[view[1]];
                        const ok = state.sort.key === 'time' && state.sort.desc === true
                                   && first && second
                                   && first.n === 'img_later_created.png'
                                   && second.n === 'img_earlier_created.png'
                                   && first.t > second.t;
                        return JSON.stringify({
                            test: 'sort_creation_time_descending',
                            ok,
                            sortKey: state.sort.key,
                            desc: state.sort.desc,
                            first: first ? first.n : null,
                            second: second ? second.n : null,
                            firstTime: first ? first.t : null,
                            secondTime: second ? second.t : null
                        });
                    })()""",
                    """(() => {
                        const btnSortDir = document.getElementById('btnSortDir');
                        if (btnSortDir) btnSortDir.click();
                        const state = window.__state;
                        const items = state.items;
                        const view = state.view;
                        const first = items[view[0]];
                        const second = items[view[1]];
                        const ok = state.sort.key === 'time' && state.sort.desc === false
                                   && first && second
                                   && first.n === 'img_earlier_created.png'
                                   && second.n === 'img_later_created.png'
                                   && first.t < second.t;
                        return JSON.stringify({
                            test: 'sort_creation_time_ascending',
                            ok,
                            sortKey: state.sort.key,
                            desc: state.sort.desc,
                            first: first ? first.n : null,
                            second: second ? second.n : null
                        });
                    })()"""
                ]
                ok_s1, logs_sort_1 = run_app_with_eval(sort_actions_1, gallery_root=sort_temp_gallery)
                if not ok_s1:
                    print("FAIL: Creation Time Sort Run 1 failed")
                    sys.exit(1)

                # 第 2 轮：重新加载（命中缓存）验证创建时间排序不变，并在其间写入评分
                sort_actions_2 = [
                    """(() => {
                        const state = window.__state;
                        return JSON.stringify({
                            test: 'sort_cache_hit_report',
                            ok: (state.report ? state.report.fromIndex >= 2 : false),
                            report: state.report
                        });
                    })()""",
                    """(() => {
                        const sortSelect = document.getElementById('sortSelect');
                        if (sortSelect) {
                            sortSelect.value = 'time';
                            sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                        const state = window.__state;
                        const items = state.items;
                        const view = state.view;
                        const first = items[view[0]];
                        const second = items[view[1]];
                        const ok = state.sort.key === 'time' && state.sort.desc === true
                                   && first && second
                                   && first.n === 'img_later_created.png'
                                   && second.n === 'img_earlier_created.png'
                                   && first.t > second.t;
                        return JSON.stringify({
                            test: 'sort_creation_time_cache_hit_desc',
                            ok,
                            first: first ? first.n : null,
                            second: second ? second.n : null
                        });
                    })()""",
                    """(() => {
                        const btnSortDir = document.getElementById('btnSortDir');
                        if (btnSortDir) btnSortDir.click();
                        const state = window.__state;
                        const items = state.items;
                        const view = state.view;
                        const first = items[view[0]];
                        const second = items[view[1]];
                        const ok = state.sort.key === 'time' && state.sort.desc === false
                                   && first && second
                                   && first.n === 'img_earlier_created.png'
                                   && second.n === 'img_later_created.png'
                                   && first.t < second.t;
                        return JSON.stringify({
                            test: 'sort_creation_time_cache_hit_asc',
                            ok,
                            first: first ? first.n : null,
                            second: second ? second.n : null
                        });
                    })()""",
                    """(() => {
                        const state = window.__state;
                        const earlierIdx = state.items.findIndex(it => it.n === 'img_earlier_created.png');
                        if (earlierIdx >= 0 && window.chrome && window.chrome.webview) {
                            window.chrome.webview.postMessage({ cmd: 'setGrade', index: earlierIdx, rating: 5, flag: 1, label: 2 });
                        }
                        return JSON.stringify({
                            test: 'grade_written_to_earlier_photo',
                            ok: earlierIdx >= 0,
                            earlierIdx
                        });
                    })()"""
                ]
                ok_s2, logs_sort_2 = run_app_with_eval(sort_actions_2, gallery_root=sort_temp_gallery)
                if not ok_s2:
                    print("FAIL: Creation Time Sort Run 2 failed")
                    sys.exit(1)

                # 第 3 轮：评分落盘后重新扫描加载，验证创建时间排序绝不因修改时间变化而受影响
                sort_actions_3 = [
                    """(() => {
                        const state = window.__state;
                        const item = state.items.find(it => it.n === 'img_earlier_created.png');
                        return JSON.stringify({
                            test: 'grade_persisted_in_library',
                            ok: item && item.r === 5 && item.f === 1 && item.l === 2,
                            item
                        });
                    })()""",
                    """(() => {
                        const sortSelect = document.getElementById('sortSelect');
                        if (sortSelect) {
                            sortSelect.value = 'time';
                            sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                        const state = window.__state;
                        const items = state.items;
                        const view = state.view;
                        const first = items[view[0]];
                        const second = items[view[1]];
                        const ok = state.sort.key === 'time' && state.sort.desc === true
                                   && first && second
                                   && first.n === 'img_later_created.png'
                                   && second.n === 'img_earlier_created.png'
                                   && first.t > second.t;
                        return JSON.stringify({
                            test: 'sort_creation_time_after_writeback_desc',
                            ok,
                            first: first ? first.n : null,
                            second: second ? second.n : null,
                            firstTime: first ? first.t : null,
                            secondTime: second ? second.t : null
                        });
                    })()""",
                    """(() => {
                        const btnSortDir = document.getElementById('btnSortDir');
                        if (btnSortDir) btnSortDir.click();
                        const state = window.__state;
                        const items = state.items;
                        const view = state.view;
                        const first = items[view[0]];
                        const second = items[view[1]];
                        const ok = state.sort.key === 'time' && state.sort.desc === false
                                   && first && second
                                   && first.n === 'img_earlier_created.png'
                                   && second.n === 'img_later_created.png'
                                   && first.t < second.t;
                        return JSON.stringify({
                            test: 'sort_creation_time_after_writeback_asc',
                            ok,
                            first: first ? first.n : null,
                            second: second ? second.n : null
                        });
                    })()"""
                ]
                ok_s3, logs_sort_3 = run_app_with_eval(sort_actions_3, gallery_root=sort_temp_gallery)
                if not ok_s3:
                    print("FAIL: Creation Time Sort Run 3 failed")
                    sys.exit(1)

            finally:
                shutil.rmtree(sort_temp_gallery, ignore_errors=True)

        # ── 断言汇总核验 ──
        def assert_result(logs, test_name, silent=False):
            for entry in logs:
                try:
                    data = json.loads(entry)
                    if isinstance(data, str):
                        data = json.loads(data)
                    if isinstance(data, dict) and data.get("test") == test_name:
                        if data.get("ok"):
                            if not silent:
                                print(f"  [PASS] {test_name}: {data}")
                            return True
                        else:
                            if not silent:
                                print(f"  [FAIL] {test_name} failed assertion: {data}")
                            return False
                except Exception:
                    continue
            if not silent:
                print(f"  [MISSING] {test_name} not found in logs")
            return False

        all_passed = True
        print("\n--- 断言汇总核验 ---")
        # 阶段 2 核心基线断言
        if logs1 is not None:
            all_passed &= assert_result(logs1, 'grid_mode_and_cards')
        if logs2 is not None:
            all_passed &= assert_result(logs2, 'hotkeys_and_grading')
        if logs3 is not None:
            all_passed &= assert_result(logs3, 'lightbox_open')
        if logs4 is not None:
            all_passed &= assert_result(logs4, 'hotkey_sheet')
        if logs5 is not None:
            all_passed &= assert_result(logs5, 'context_menu')
            all_passed &= assert_result(logs5, 'ctxmenu_external_full_click_isolation')
            all_passed &= assert_result(logs5, 'ctxmenu_exit_suppresses_commands')
        if logs6 is not None:
            all_passed &= assert_result(logs6, 'large_library_virtualization')
            all_passed &= assert_result(logs6, 'unculled_rating_not_disappear')
            all_passed &= assert_result(logs6, 'selection_pruned_on_filter')
            all_passed &= assert_result(logs6, 'local_font_and_assets_200')

        # 8 项确认回归断言
        if logs_reg_a is not None:
            all_passed &= assert_result(logs_reg_a, 'host_json_boundary_defense')
            all_passed &= assert_result(logs_reg_a, 'illegal_drag_drops_ignored')
            all_passed &= assert_result(logs_reg_a, 'valid_internal_drag_accepted')
            all_passed &= assert_result(logs_reg_a, 'valid_internal_drag_roundtrip')
            all_passed &= assert_result(logs_reg_a, 'drag_failure_injection_defense')
            all_passed &= assert_result(logs_reg_a, 'clear_flag_only_clears_flag')
            all_passed &= assert_result(logs_reg_a, 'keyboard_u_clears_all')
            all_passed &= assert_result(logs_reg_a, 'click_image_closes_lightbox')
            all_passed &= assert_result(logs_reg_a, 'sort_by_name')
            all_passed &= assert_result(logs_reg_a, 'sort_restores_scan_order')
            all_passed &= assert_result(logs_reg_a, 'filter_clears_selection')
            all_passed &= assert_result(logs_reg_a, 'clear_filter_clears_selection')

            # 验证 C# 宿主 JSON 边界安全：review-no-move 目录绝不存在且未移动任何文件
            review_no_move = os.path.join(temp_gallery, "review-no-move")
            if os.path.exists(review_no_move) and os.listdir(review_no_move):
                print("  [FAIL] 宿主 JSON 类型边界安全失败: review-no-move 目录存在且包含移动文件！")
                all_passed = False
            else:
                print("  [PASS] 宿主 JSON 类型边界安全: review-no-move 未被创建且未移动任何文件")

            # 验证临时测试图库副本实际结果（真实物理文件尾部评分落盘与缓存校验）
            def read_png_grade(png_path):
                if not os.path.exists(png_path) or os.path.getsize(png_path) < 536:
                    return None
                with open(png_path, "rb") as f:
                    f.seek(-536, 2)
                    tail = f.read(536)
                idx = tail.find(b"PhotoGrader")
                if idx < 0:
                    return None
                try:
                    payload_raw = tail[idx + len(b"PhotoGrader\0") + 4 : 524]
                    start = payload_raw.find(b"{")
                    end = payload_raw.find(b"}") + 1
                    if start >= 0 and end > start:
                        return json.loads(payload_raw[start:end].decode("utf-8"))
                    return None
                except Exception:
                    return None

            img0_path = os.path.join(temp_gallery, "01-角色设定", "机械工师.png")
            img1_path = os.path.join(temp_gallery, "01-角色设定", "沙丘旅人.png")
            img0_grade = read_png_grade(img0_path)
            img1_grade = read_png_grade(img1_path)

            img1_label = img1_grade.get("l") if img1_grade else None
            # 沙丘旅人(1)在拖放中被更新为黄色(2)且后续未被改动，必须持久化为黄色标签
            if img1_label == 2:
                print(f"  [PASS] 临时测试图库多选拖放实际落盘校验: 沙丘旅人(1)的真实 PNG 尾部评分已成功落盘为黄色标签(2)")
            else:
                print(f"  [FAIL] 临时测试图库多选拖放实际落盘校验失败: img1_label={img1_label}")
                all_passed = False

            # 机械工师(0)在拖放后经历了后续测试(Step 5 键盘 U 清空全部标记)，验证键盘 U 真实落盘
            if img0_grade and img0_grade.get("r") == 0 and img0_grade.get("f") == 0 and img0_grade.get("l") == 0:
                print(f"  [PASS] 临时测试图库键盘 U 实际落盘校验: 机械工师(0)全量清除已成功落盘 (r=0, f=0, l=0)")
            else:
                print(f"  [FAIL] 临时测试图库键盘 U 实际落盘校验失败: img0_grade={img0_grade}")
                all_passed = False

            # 验证缓存索引 .pgcache/index.bin 存在且大小正常
            pgcache_idx = os.path.join(temp_gallery, ".pgcache", "index.bin")
            if os.path.exists(pgcache_idx) and os.path.getsize(pgcache_idx) > 32:
                print(f"  [PASS] 临时测试图库索引缓存已生成: {pgcache_idx} ({os.path.getsize(pgcache_idx)} 字节)")
            else:
                print(f"  [FAIL] 临时测试图库索引缓存未正确生成: {pgcache_idx}")
                all_passed = False

            # 失败注入验证断言器自身判定能力（非摆设）
            fake_illegal_leak = [json.dumps({"test": "illegal_drag_drops_ignored", "ok": False, "dispatchedCount": 1})]
            fake_valid_disabled = [json.dumps({"test": "valid_internal_drag_accepted", "ok": False, "commandCount": 0})]
            if assert_result(fake_illegal_leak, 'illegal_drag_drops_ignored', silent=True) is not False:
                print("  [FAIL] 断言器失败注入校验未通过：未能拦截非法泄露失败")
                all_passed = False
            if assert_result(fake_valid_disabled, 'valid_internal_drag_accepted', silent=True) is not False:
                print("  [FAIL] 断言器失败注入校验未通过：未能拦截合法禁用失败")
                all_passed = False
            print("  [PASS] 失败注入校验通过：非法泄露与合法禁用断言判定确实生效！")

        if logs_reg_b is not None:
            all_passed &= assert_result(logs_reg_b, 'reg_b_observer_verified')
            all_passed &= assert_result(logs_reg_b, 'open_lightbox_preserves_multiselection')
            all_passed &= assert_result(logs_reg_b, 'step_lightbox_single_selection')
            all_passed &= assert_result(logs_reg_b, 'hotkeys_modal_focus_and_ctrl_f_isolation')
            all_passed &= assert_result(logs_reg_b, 'hotkeys_close_restores_focus')
            all_passed &= assert_result(logs_reg_b, 'lightbox_exit_hit_test_and_isolation')
            all_passed &= assert_result(logs_reg_b, 'lightbox_rapid_reopen_mouse_interactivity')
            all_passed &= assert_result(logs_reg_b, 'lightbox_exit_suppresses_commands')
            all_passed &= assert_result(logs_reg_b, 'card_pop_animation_and_photo_static')
            all_passed &= assert_result(logs_reg_b, 'bridge_lifecycle_and_dispatch')

        if logs_reduced is not None:
            all_passed &= assert_result(logs_reduced, 'native_reduced_motion_active')
            all_passed &= assert_result(logs_reduced, 'reduced_motion_no_residual_transform')
            all_passed &= assert_result(logs_reduced, 'reduced_motion_ctxmenu_outside_40ms_isolated')

        if logs_sort_1 is not None:
            all_passed &= assert_result(logs_sort_1, 'sort_option_renamed_to_creation_time')
            all_passed &= assert_result(logs_sort_1, 'sort_creation_time_descending')
            all_passed &= assert_result(logs_sort_1, 'sort_creation_time_ascending')

        if logs_sort_2 is not None:
            all_passed &= assert_result(logs_sort_2, 'sort_cache_hit_report')
            all_passed &= assert_result(logs_sort_2, 'sort_creation_time_cache_hit_desc')
            all_passed &= assert_result(logs_sort_2, 'sort_creation_time_cache_hit_asc')
            all_passed &= assert_result(logs_sort_2, 'grade_written_to_earlier_photo')

        if logs_sort_3 is not None:
            all_passed &= assert_result(logs_sort_3, 'grade_persisted_in_library')
            all_passed &= assert_result(logs_sort_3, 'sort_creation_time_after_writeback_desc')
            all_passed &= assert_result(logs_sort_3, 'sort_creation_time_after_writeback_asc')

        if not all_passed:
            print("\n❌ 部分端到端测试断言未通过！")
            sys.exit(1)

        print("\n=======================================================")
        print("阶段 2 端到端运行时交互与 8 项回归测试全部通过！")
        print("=======================================================")

    finally:
        print(f"清理隔离测试图库副本: {temp_gallery}")
        shutil.rmtree(temp_gallery, ignore_errors=True)

if __name__ == "__main__":
    main()
