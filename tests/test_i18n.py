"""M4 i18n 檢查：透過 node 執行 tests/check_i18n_keys.js 驗證 zh/en key 完全一致。"""
import os
import subprocess


def test_i18n_keys_match():
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "check_i18n_keys.js")
    res = subprocess.run(
        ["node", script],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"i18n key check failed:\nstdout: {res.stdout}\nstderr: {res.stderr}"
    assert "OK:" in res.stdout
