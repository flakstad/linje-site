"""Build or verify the deterministic, public guide example download."""
import io
from pathlib import Path
import sys
import zipfile

root = Path(__file__).resolve().parents[1]
source = root / "examples" / "inbound-replies"
filenames = [".gitignore", "README.md", "server.mjs", "setup.mjs", "simulate.mjs",
             "inspect.mjs", "download.mjs", "example.test.mjs"]
buffer = io.BytesIO()
with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for filename in sorted(filenames):
        entry = zipfile.ZipInfo(f"inbound-replies/{filename}", (2026, 1, 1, 0, 0, 0))
        entry.compress_type = zipfile.ZIP_DEFLATED
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, (source / filename).read_bytes())
destination = root / "examples" / "inbound-replies.zip"
if "--check" in sys.argv:
    if not destination.exists() or destination.read_bytes() != buffer.getvalue():
        sys.exit("Example archive is stale. Run python3 scripts/package-example.py")
    print("Example archive matches the source files.")
else:
    destination.write_bytes(buffer.getvalue())
    print(f"Packaged {len(filenames)} example files.")
