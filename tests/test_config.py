"""Start-up checks for reachable servers."""
import pytest

from forkframe import config


@pytest.fixture
def reachable(monkeypatch):
    """A server with a public HTTPS address and no preview password."""
    monkeypatch.setattr(config, 'RAILWAY', False)
    monkeypatch.setattr(config, 'ORIGIN', 'https://forkframe.example.com')
    monkeypatch.setattr(config, 'PASSWORD', '')


def test_reachable_server_without_license_needs_a_password(reachable, monkeypatch):
    with pytest.raises(RuntimeError, match='FORKFRAME_PREVIEW_PASSWORD'):
        config.check_config()
    monkeypatch.setattr(config, 'PASSWORD', 'x' * 16)
    config.check_config()


def test_licensed_server_signs_everyone_in_instead(reachable):
    # Organization mode puts every page behind sign-in; a preview password would only add a second login.
    config.check_config(organization=True)


def test_origin_must_be_https(reachable, monkeypatch):
    monkeypatch.setattr(config, 'ORIGIN', 'http://forkframe.example.com')
    with pytest.raises(RuntimeError, match='HTTPS'):
        config.check_config(organization=True)
