from pathlib import Path

import pytest

from freelance.menubar_sync import mac_folder, url


def test_mac_folder_is_off_with_no_setting(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FREELANCE_MENUBAR_FOLDER", raising=False)
    assert mac_folder(tmp_path) == ""


def test_mac_folder_reads_the_data_directory_setting(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FREELANCE_MENUBAR_FOLDER", raising=False)
    (tmp_path / "menubar.json").write_text('{"folder": "/Users/jane/FreelanceTimer/"}')
    assert mac_folder(tmp_path) == "/Users/jane/FreelanceTimer"


def test_mac_folder_prefers_the_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FREELANCE_MENUBAR_FOLDER", "/Users/sam/Timer")
    (tmp_path / "menubar.json").write_text('{"folder": "/Users/jane/FreelanceTimer"}')
    assert mac_folder(tmp_path) == "/Users/sam/Timer"


def test_url_quotes_the_folder_and_parts() -> None:
    assert url("/Users/jane/My Timer", "commands", "1.txt").endswith("/files/Users/jane/My%20Timer/commands/1.txt")
