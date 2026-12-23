"""Offline release packaging metadata checks; all binaries/configuration below are fixtures."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "package-free-portable.ps1"
WORKFLOW = ROOT / ".github" / "workflows" / "free-release.yml"


class FreePortableBundle(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="donut-package-fixture-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        assert self.root.resolve().parent == Path(tempfile.gettempdir()).resolve()
        self.source = self.root / "source"
        self.source.mkdir()
        (self.source / "donutbrowser.exe").write_bytes(b"fixture only, never executed")
        (self.source / "resources").mkdir()
        (self.source / "resources" / "asset.txt").write_text("fixture")

    def pack(self, output, ok=True):
        output.mkdir(exist_ok=True)
        shell = shutil.which("pwsh") or shutil.which("powershell")
        if not shell:
            self.fail("PowerShell is required for the Windows portable packager")
        p = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-File", str(SCRIPT),
                            "-SourceDirectory", str(self.source), "-OutputDirectory", str(output)],
                           capture_output=True, timeout=30)
        self.assertEqual(p.returncode == 0, ok, "unexpected packaging result")
        return output / "DonutOS-portable-x64.zip"

    def test_release_uses_guarded_packager_and_never_provisions_a_shared_key(self):
        text = WORKFLOW.read_text(encoding="utf-8").lower()
        self.assertNotIn("automation-token.txt", text)
        self.assertIn("./scripts/package-free-portable.ps1 -sourcedirectory", text)
        self.assertIn("scripts/test_free_portable_package.py", text)

    def test_manifest_and_upgrade_leave_local_state_untouched(self):
        archive = self.pack(self.root / "build")
        with ZipFile(archive) as z:
            names = [name.replace("\\", "/").lower() for name in z.namelist()]
            self.assertIn("donutos-portable/.portable", names)
            self.assertIn("donutos-portable/donutos.exe", names)
            self.assertFalse(any("config" in name.split("/") or
                                 "automation-token.txt" in name.split("/") for name in names))
            installs = [self.root / "test-install-a", self.root / "test-install-b"]
            for install in installs:
                z.extractall(install)
                self.assertFalse((install / "DonutOS-portable/config/automation-token.txt").exists())
            marker = installs[0] / "DonutOS-portable/config/automation-token.txt"
            marker.parent.mkdir()
            marker.write_bytes(b"FIXTURE_NOT_A_CREDENTIAL")
            z.extractall(installs[0])
            self.assertEqual(marker.read_bytes(), b"FIXTURE_NOT_A_CREDENTIAL")

    def test_rejects_residual_staging_even_with_a_benign_file(self):
        output = self.root / "stale"
        (output / "DonutOS-portable").mkdir(parents=True)
        (output / "DonutOS-portable" / "safe-dummy").touch()
        self.assertFalse(self.pack(output, ok=False).exists())

    def test_rejects_named_credential_in_resources_without_archiving_it(self):
        (self.source / "resources" / "AuToMaTiOn-ToKeN.TxT").touch()  # empty synthetic file
        self.assertFalse(self.pack(self.root / "bad-input", ok=False).exists())


if __name__ == "__main__":
    unittest.main()
