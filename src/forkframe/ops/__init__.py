"""File operations. Each module validates its own recipes."""


def register_heif():
    """Let Pillow open HEIC/HEIF when pillow-heif is installed."""
    try:
        import pillow_heif
    except ImportError:
        return False
    pillow_heif.register_heif_opener()
    return True
