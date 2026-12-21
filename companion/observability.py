"""Numeric memory observations. Never imports Metal from the HTTP thread."""
import os
import threading
import time

import psutil

_lock = threading.Lock()
_gpu = {"active_bytes": None, "cache_bytes": None, "operation_peak_bytes": None,
        "session_peak_bytes": None, "sampled_at": None, "asr_loaded": False}


def update_gpu(mx, asr_loaded=None):
    """Call only from the serial MLX worker, after each operation/token update."""
    try:
        values = {"active_bytes": int(mx.get_active_memory()),
                  "cache_bytes": int(mx.get_cache_memory()),
                  "operation_peak_bytes": int(mx.get_peak_memory()), "sampled_at": time.time()}
    except (AttributeError, RuntimeError):
        return
    with _lock:
        values["session_peak_bytes"] = max(_gpu["session_peak_bytes"] or 0, values["operation_peak_bytes"])
        _gpu.update(values)
        if asr_loaded is not None:
            _gpu["asr_loaded"] = asr_loaded


def snapshot():
    with _lock:
        result = {"mlx": dict(_gpu), "time": time.time()}
    try:
        result["python_rss_bytes"] = psutil.Process(os.getpid()).memory_info().rss
    except (psutil.Error, OSError):
        result["python_rss_bytes"] = None
    try:
        mem, swap = psutil.virtual_memory(), psutil.swap_memory()
        result.update(mac_total_bytes=mem.total, mac_available_bytes=mem.available,
                      mac_swap_used_bytes=swap.used)
    except (psutil.Error, OSError):
        result.update(mac_total_bytes=None, mac_available_bytes=None, mac_swap_used_bytes=None)
    return result
