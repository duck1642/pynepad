"""Unit tests for native WebView2 dispatch and ZoomController."""

import sys
import threading
import types
import unittest
from collections.abc import Callable
from types import SimpleNamespace
from unittest.mock import patch

from backend.app.settings import ZOOM_DEFAULT, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP
from backend.app.webview_zoom import ZoomController, invoke_webview


class _FakeZoomChangedEvent:
    def __init__(self) -> None:
        self.handlers: list[Callable[[object, object], None]] = []

    def __iadd__(self, handler: Callable[[object, object], None]) -> "_FakeZoomChangedEvent":
        self.handlers.append(handler)
        return self

    def fire(self) -> None:
        for handler in list(self.handlers):
            handler(None, None)


class _FakeWebView:
    def __init__(self, zoom_factor: float = 1.0) -> None:
        self.ZoomFactor = zoom_factor
        self.ZoomFactorChanged = _FakeZoomChangedEvent()
        self.assigned: list[float] = []

    def __setattr__(self, name: str, value: object) -> None:
        object.__setattr__(self, name, value)
        if name == "ZoomFactor" and hasattr(self, "assigned"):
            self.assigned.append(float(value))  # type: ignore[arg-type]


class InvokeWebViewTests(unittest.TestCase):
    def test_returns_false_without_ready_native_handle(self) -> None:
        called: list[object] = []
        cases = (
            None,
            SimpleNamespace(),
            SimpleNamespace(native=None),
            SimpleNamespace(native=SimpleNamespace(webview=None)),
            SimpleNamespace(
                native=SimpleNamespace(
                    webview=object(), IsDisposed=True, IsHandleCreated=True
                )
            ),
            SimpleNamespace(
                native=SimpleNamespace(
                    webview=object(), IsDisposed=False, IsHandleCreated=False
                )
            ),
        )
        for window in cases:
            with self.subTest(window=window):
                self.assertFalse(invoke_webview(window, called.append))
        self.assertEqual(called, [])

    def test_dispatches_directly_or_via_form_invoke(self) -> None:
        fake_system = types.ModuleType("System")
        fake_system.Action = lambda fn: fn  # type: ignore[attr-defined]
        wv = object()
        received: list[object] = []

        direct_form = SimpleNamespace(
            webview=wv, IsDisposed=False, IsHandleCreated=True, InvokeRequired=False
        )
        invoked_callbacks: list[Callable[[], None]] = []
        marshaled_form = SimpleNamespace(
            webview=wv,
            IsDisposed=False,
            IsHandleCreated=True,
            InvokeRequired=True,
            Invoke=invoked_callbacks.append,
        )

        with patch.dict(sys.modules, {"System": fake_system}):
            self.assertTrue(
                invoke_webview(SimpleNamespace(native=direct_form), received.append)
            )
            self.assertEqual(received, [wv])

            self.assertTrue(
                invoke_webview(SimpleNamespace(native=marshaled_form), received.append)
            )
            self.assertEqual(len(invoked_callbacks), 1)
            self.assertEqual(len(received), 1)
            invoked_callbacks[0]()
            self.assertEqual(received, [wv, wv])


class ZoomControllerTests(unittest.TestCase):
    def _make_controller(
        self,
        *,
        load_zoom: Callable[[], object] = lambda: ZOOM_DEFAULT,
        save_zoom: Callable[[int], None] | None = None,
        invoke: Callable[[object, Callable[[object], None]], bool] | None = None,
        on_zoom_changed: Callable[[], None] | None = None,
    ) -> tuple[ZoomController, _FakeWebView, list[int], list[int]]:
        wv = _FakeWebView()
        saved: list[int] = []
        changed: list[int] = []

        def default_invoke(
            _window: object, fn: Callable[[object], None]
        ) -> bool:
            fn(wv)
            return True

        controller = ZoomController(
            get_window=lambda: object(),
            on_zoom_changed=on_zoom_changed or (lambda: changed.append(1)),
            load_zoom=load_zoom,
            save_zoom=save_zoom or saved.append,
            invoke=invoke or default_invoke,
        )
        return controller, wv, saved, changed

    def test_load_zoom_validation_and_error_fallback(self) -> None:
        valid, _wv, _saved, _changed = self._make_controller(load_zoom=lambda: 125)
        self.assertEqual(valid.get_zoom(), 125)

        for bad_value in (ZOOM_MIN - 1, ZOOM_MAX + 1, True, 100.0, "100", None):
            with self.subTest(bad_value=bad_value):
                controller, _wv, _saved, _changed = self._make_controller(
                    load_zoom=lambda v=bad_value: v
                )
                self.assertEqual(controller.get_zoom(), ZOOM_DEFAULT)

        def fail_load() -> object:
            raise RuntimeError("corrupt settings")

        fallback, _wv, _saved, _changed = self._make_controller(load_zoom=fail_load)
        self.assertEqual(fallback.get_zoom(), ZOOM_DEFAULT)

    def test_set_zoom_clamps_validates_type_and_propagates_save_errors(self) -> None:
        controller, wv, saved, _changed = self._make_controller()
        self.assertEqual(controller.set_zoom(ZOOM_MAX + 50), ZOOM_MAX)
        self.assertEqual(controller.set_zoom(ZOOM_MIN - 50), ZOOM_MIN)
        self.assertEqual(saved, [ZOOM_MAX, ZOOM_MIN])
        self.assertEqual(wv.assigned[-2:], [ZOOM_MAX / 100.0, ZOOM_MIN / 100.0])

        for bad in (True, 100.5, "100", None):
            with self.subTest(bad=bad), self.assertRaises(TypeError):
                controller.set_zoom(bad)  # type: ignore[arg-type]

        def fail_save(_percent: int) -> None:
            raise OSError("disk full")

        failing, _wv, _saved, _changed = self._make_controller(save_zoom=fail_save)
        with self.assertRaisesRegex(OSError, "disk full"):
            failing.set_zoom(120)
        # Zoom state updated in memory before save error propagated; no invoke ran.
        self.assertEqual(failing.get_zoom(), 120)

    def test_set_zoom_swallows_invoke_errors_after_persisting(self) -> None:
        def failing_invoke(_window: object, _fn: Callable[[object], None]) -> bool:
            raise RuntimeError("webview disposed")

        controller, _wv, saved, _changed = self._make_controller(invoke=failing_invoke)
        self.assertEqual(controller.set_zoom(130), 130)
        self.assertEqual(saved, [130])

    def test_step_alignment_bounds_and_reset(self) -> None:
        controller, _wv, _saved, _changed = self._make_controller(load_zoom=lambda: 105)
        self.assertEqual(controller.zoom_in(), 110)
        self.assertEqual(controller.zoom_out(), 100)

        controller.set_zoom(105)
        self.assertEqual(controller.zoom_out(), 100)

        controller.set_zoom(ZOOM_MAX - ZOOM_STEP // 2)
        self.assertEqual(controller.zoom_in(), ZOOM_MAX)
        self.assertEqual(controller.zoom_in(), ZOOM_MAX)

        controller.set_zoom(ZOOM_MIN + 1)
        self.assertEqual(controller.zoom_out(), ZOOM_MIN)
        self.assertEqual(controller.zoom_out(), ZOOM_MIN)

        self.assertEqual(controller.reset_zoom(), ZOOM_DEFAULT)

    def test_generation_guard_prevents_stale_apply_from_overwriting_newer_zoom(
        self,
    ) -> None:
        pending: list[Callable[[object], None]] = []
        wv = _FakeWebView()

        def capture_invoke(
            _window: object, fn: Callable[[object], None]
        ) -> bool:
            pending.append(fn)
            return True

        controller = ZoomController(
            get_window=lambda: object(),
            on_zoom_changed=lambda: None,
            load_zoom=lambda: ZOOM_DEFAULT,
            save_zoom=lambda _p: None,
            invoke=capture_invoke,
        )
        controller.set_zoom(120)
        controller.set_zoom(150)
        self.assertEqual(len(pending), 2)

        # Execute stale callback first, then current callback.
        pending[0](wv)
        self.assertEqual(wv.assigned, [])
        pending[1](wv)
        self.assertEqual(wv.assigned, [1.5])

    def test_on_window_loaded_subscribes_once_and_clamps_native_changes(self) -> None:
        controller, wv, saved, changed = self._make_controller(load_zoom=lambda: 110)
        controller.on_window_loaded()
        controller.on_window_loaded()
        self.assertEqual(len(wv.ZoomFactorChanged.handlers), 1)
        self.assertEqual(wv.ZoomFactor, 1.1)

        # Same rounded percent is ignored.
        wv.ZoomFactor = 1.104
        wv.ZoomFactorChanged.fire()
        self.assertEqual(changed, [])

        # Out-of-bounds native zoom is clamped back and triggers change notification.
        with patch("backend.app.webview_zoom.ZOOM_SAVE_DEBOUNCE_SECONDS", 0.02):
            wv.ZoomFactor = 9.0
            wv.ZoomFactorChanged.fire()
            self.assertEqual(wv.ZoomFactor, ZOOM_MAX / 100.0)
            self.assertEqual(controller.get_zoom(), ZOOM_MAX)
            self.assertEqual(len(changed), 1)
            deadline = threading.Event()
            deadline.wait(0.15)
            self.assertEqual(saved, [ZOOM_MAX])

    def test_debounced_save_coalesces_swallows_errors_and_cancels_on_set_zoom(
        self,
    ) -> None:
        attempts: list[int] = []
        done = threading.Event()

        def flaky_save(percent: int) -> None:
            attempts.append(percent)
            if percent == 140:
                done.set()
                raise RuntimeError("background save failed")

        controller, wv, _saved, _changed = self._make_controller(save_zoom=flaky_save)
        controller.on_window_loaded()

        with patch("backend.app.webview_zoom.ZOOM_SAVE_DEBOUNCE_SECONDS", 0.05):
            # Rapid native updates coalesce to only the latest value.
            wv.ZoomFactor = 1.2
            wv.ZoomFactorChanged.fire()
            wv.ZoomFactor = 1.4
            wv.ZoomFactorChanged.fire()
            self.assertTrue(done.wait(1.0))
            threading.Event().wait(0.05)
            self.assertEqual(attempts, [140])

            # Explicit set_zoom cancels any pending timer so stale value is not saved.
            attempts.clear()
            wv.ZoomFactor = 1.3
            wv.ZoomFactorChanged.fire()
            controller.set_zoom(150)
            threading.Event().wait(0.12)
            self.assertEqual(attempts, [150])


if __name__ == "__main__":
    unittest.main()
