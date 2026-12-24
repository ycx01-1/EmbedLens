#!/usr/bin/env python3
"""Create the EmbedLens Windows desktop shortcut via the system ShellLink COM API.

Uses raw ctypes COM vtable calls (no PowerShell COM automation, no pywin32) so the
resulting .lnk is byte-for-byte standard: it contains a PIDL, real volume serial,
and Explorer-icon-cache metadata. Hand-built minimal .lnk files lack a PIDL and
a valid VolumeID, which makes Explorer fall back to a blank/default icon.
"""
from __future__ import annotations

import ctypes
import uuid
from ctypes import wintypes
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXE = ROOT / "node_modules" / "electron" / "dist" / "electron.exe"
ICON = ROOT / "assets" / "EmbedLens-icon.ico"
DESCRIPTION = "EmbedLens - AI 嵌入式硬件调试工作台"

CLSID_SHELL_LINK = uuid.UUID("00021401-0000-0000-C000-000000000046")
IID_ISHELL_LINK_W = uuid.UUID("000214F9-0000-0000-C000-000000000046")
IID_IPERSIST_FILE = uuid.UUID("0000010B-0000-0000-C000-000000000046")
CLSCTX_INPROC_SERVER = 1


def guid(value: uuid.UUID) -> ctypes.Array:
    return ctypes.create_string_buffer(value.bytes_le, 16)


def vcall(obj: ctypes.c_void_p, index: int, restype, *argtypes):
    vtbl = ctypes.cast(obj, ctypes.POINTER(ctypes.c_void_p)).contents
    slot = ctypes.cast(
        ctypes.c_void_p(vtbl.value + index * ctypes.sizeof(ctypes.c_void_p)),
        ctypes.POINTER(ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)),
    )
    return slot.contents


def release(obj: ctypes.c_void_p) -> None:
    if obj:
        vcall(obj, 2, ctypes.c_ulong)(obj)


def system_desktop() -> Path:
    """CSIDL_DESKTOPDIRECTORY (0x10) respects redirected desktops, e.g. D:\\桌面."""
    buffer = ctypes.create_unicode_buffer(260)
    result = ctypes.windll.shell32.SHGetFolderPathW(None, 0x10, None, 0, buffer)
    if result != 0 or not buffer.value:
        raise SystemExit("无法读取系统桌面路径")
    return Path(buffer.value)


def create_shortcut(destination: Path) -> None:
    ole32 = ctypes.windll.ole32
    ole32.CoInitialize(None)
    link = ctypes.c_void_p()
    persist = ctypes.c_void_p()
    try:
        hr = ole32.CoCreateInstance(
            ctypes.byref(guid(CLSID_SHELL_LINK)),
            None,
            CLSCTX_INPROC_SERVER,
            ctypes.byref(guid(IID_ISHELL_LINK_W)),
            ctypes.byref(link),
        )
        if hr != 0 or not link.value:
            raise RuntimeError(f"CoCreateInstance(ShellLink) failed: 0x{hr & 0xFFFFFFFF:08X}")

        # IShellLinkW vtable slots
        vcall(link, 7, ctypes.c_long, wintypes.LPCWSTR)(link, DESCRIPTION)
        vcall(link, 9, ctypes.c_long, wintypes.LPCWSTR)(link, str(ROOT))
        vcall(link, 11, ctypes.c_long, wintypes.LPCWSTR)(link, f'"{ROOT}"')
        vcall(link, 17, ctypes.c_long, wintypes.LPCWSTR, ctypes.c_int)(
            link, f"{ICON},0", 0
        )
        vcall(link, 20, ctypes.c_long, wintypes.LPCWSTR)(link, str(EXE))
        vcall(link, 15, ctypes.c_long, ctypes.c_int)(link, 1)  # SW_SHOWNORMAL

        hr = vcall(link, 0, ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(
            link, ctypes.byref(guid(IID_IPERSIST_FILE)), ctypes.byref(persist)
        )
        if hr != 0 or not persist.value:
            raise RuntimeError(f"QueryInterface(IPersistFile) failed: 0x{hr & 0xFFFFFFFF:08X}")

        # IPersistFile::Save is slot 6
        hr = vcall(persist, 6, ctypes.c_long, wintypes.LPCWSTR, wintypes.BOOL)(
            persist, str(destination), True
        )
        if hr != 0:
            raise RuntimeError(f"IPersistFile::Save failed: 0x{hr & 0xFFFFFFFF:08X}")
    finally:
        release(persist)
        release(link)
        ole32.CoUninitialize()


def refresh_icon_cache() -> None:
    # SHCNE_ASSOCCHANGED | SHCNF_FLUSH
    ctypes.windll.shell32.SHChangeNotify(0x08000000, 0x1000, None, None)
    ctypes.windll.user32.SystemParametersInfoW(0x0017, 0, None, 0)  # SPI_SETICONTITLELOGFONT (noop refresh)


def main() -> None:
    if not EXE.is_file():
        raise SystemExit(f"electron.exe not found: {EXE}")
    if not ICON.is_file():
        raise SystemExit(f"icon not found: {ICON}")
    destination = system_desktop() / "EmbedLens.lnk"
    create_shortcut(destination)
    refresh_icon_cache()
    print(f"created: {destination} ({destination.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
