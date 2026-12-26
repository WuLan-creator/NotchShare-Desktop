#!/usr/bin/env python3
"""Build the x86_64 macOS RDP client, never replace an installed app.

Usage: python3 tools/candidate/build-mac-rdp.py .local/mac-rdp
Requires the macOS command line tools, CMake 3.31 and Ninja on PATH.
"""
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

# Source releases and checksums, independent of the installed NotchShare profile.
SOURCES = [
    ("freerdp", "FreeRDP-3.34.2", "LICENSE",
     "257b0a89562166adc3e752a2425a4e26dead741f2eaed8afefb741c8f631d187",
     "https://codeload.github.com/FreeRDP/FreeRDP/tar.gz/refs/tags/3.34.2"),
    ("openssl", "OpenSSL-3.5.10", "LICENSE.txt",
     "809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03",
     "https://www.openssl.org/source/openssl-3.5.10.tar.gz"),
    ("sdl", "SDL3-3.4.22", "LICENSE.txt",
     "60311d7eb782ba4db8dcf29c01c25e04071973a464a31dd96016dcdbe3ec9427",
     "https://www.libsdl.org/release/SDL3-3.4.22.tar.gz"),
    ("ft", "FreeType-2.15.0", "docs/FTL.TXT",
     "93cd47eb719c325107f2d3cf087d06299e944c3b48a40b55537302304dea1dd5",
     "https://downloads.sourceforge.net/project/freetype/freetype2/2.15.0/freetype-2.15.0.tar.xz",
     "https://download.savannah.gnu.org/releases/freetype/freetype-2.15.0.tar.xz"),
    ("ttf", "SDL3_ttf-3.2.2", "LICENSE.txt",
     "63547d58d0185c833213885b635a2c0548201cc8f301e6587c0be1a67e1e045d",
     "https://www.libsdl.org/projects/SDL_ttf/release/SDL3_ttf-3.2.2.tar.gz"),
]


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def build(root, output):
    prefix = root / "prefix"
    env = dict(os.environ, MACOSX_DEPLOYMENT_TARGET="14.0", CMAKE_PREFIX_PATH=str(prefix))

    def run(*args, cwd=root):
        subprocess.run(args, cwd=cwd, env=env, check=True)

    for name, _, _, checksum, *urls in SOURCES:
        archive = root / (name + ".archive")
        for url in urls:
            try:
                run("curl", "--proto", "=https", "-fsSL", "--retry", "1", "--max-time", "150",
                    url, "-o", archive)
            except subprocess.CalledProcessError:
                continue
            if digest(archive) == checksum:
                break
        else:
            raise RuntimeError("No verified source for " + name)
        (root / name).mkdir()
        run("tar", "-xf", archive, "-C", name, "--strip-components=1")

    def cmake(name, options, target=None):
        folder = name + "-build"
        run("cmake", "-G", "Ninja", "-S", name, "-B", folder, "-DCMAKE_BUILD_TYPE=Release",
            "-DCMAKE_INSTALL_PREFIX=" + str(prefix), "-DBUILD_SHARED_LIBS=OFF",
            *["-D" + flag for flag in options])
        run("nice", "-n", "10", "cmake", "--build", folder, "-j4",
            "--target", target or "install")
        return root / folder

    ssl = root / "openssl"
    run("perl", "./Configure", "darwin64-x86_64-cc", "-O2", "no-shared", "no-tests", "no-docs",
        "no-module", "--prefix=" + str(prefix), "--openssldir=" + str(prefix / "ssl"), cwd=ssl)
    run("nice", "-n", "10", "make", "-j4", "build_libs", cwd=ssl)
    run("make", "install_dev", cwd=ssl)
    cmake("sdl", "SDL_SHARED=OFF SDL_STATIC=ON SDL_TEST_LIBRARY=OFF SDL_TESTS=OFF SDL_EXAMPLES=OFF".split())
    cmake("ft", ["FT_DISABLE_" + lib + "=TRUE" for lib in ("HARFBUZZ", "BROTLI", "PNG", "BZIP2", "ZLIB")])
    cmake("ttf", "SDLTTF_VENDORED=OFF SDLTTF_HARFBUZZ=OFF SDLTTF_PLUTOSVG=OFF SDLTTF_SAMPLES=OFF".split())
    flags = " ".join([
        "BUILD_TESTING=OFF WITH_CLIENT=ON WITH_SERVER=OFF",
        "WITH_SERVER_INTERFACE=OFF WITH_SAMPLE=OFF WITH_CLIENT_SDL=ON WITH_CLIENT_SDL3=ON",
        "WITH_CLIENT_SDL2=OFF WITH_CLIENT_MAC=OFF WITH_SDL_LINK_SHARED=OFF WITH_X11=OFF",
        "WITH_WAYLAND=OFF WITH_FFMPEG=OFF WITH_SWSCALE=OFF WITH_APPLE_VIDEOTOOLBOX=ON",
        "WITH_KRB5=OFF WITH_MANPAGES=OFF WITH_CUPS=OFF WITH_PCSC_WINPR=OFF",
        "WITH_AAD=OFF WITH_WINPR_JSON=OFF WITH_FUSE=OFF WITH_URIPARSER=OFF",
        "WITH_FREERDP_DEPRECATED=OFF WITH_WEBVIEW=OFF CHANNEL_URBDRC=OFF CHANNEL_URBDRC_CLIENT=OFF",
        "CHANNEL_SMARTCARD=OFF CHANNEL_PRINTER=OFF CHANNEL_AUDIN=OFF CHANNEL_DRIVE=OFF"
    ]).split()
    flags.extend(["OPENSSL_ROOT_DIR=" + str(prefix), "OPENSSL_USE_STATIC_LIBS=TRUE"])
    build_dir = cmake("freerdp", flags, "sdl3-freerdp")
    package = root / "package"
    package.mkdir()
    binary = package / "sdl-freerdp"
    shutil.copyfile(build_dir / "client/SDL/SDL3/sdl-freerdp", binary)
    binary.chmod(0o700)
    run("strip", "-x", binary)
    run("codesign", "--force", "-s", "-", "--identifier", "com.freerdp.client.sdl3", binary)
    run("codesign", "--verify", "--strict", binary)
    links = subprocess.check_output(["otool", "-L", binary], text=True).splitlines()[1:]
    if not any("VideoToolbox.framework" in line for line in links) or any(
            not line.strip().startswith(("/System/", "/usr/lib/")) for line in links):
        raise RuntimeError("Expected only system libraries including VideoToolbox")
    for name, label, license_file, *_ in SOURCES:
        shutil.copyfile(root / name / license_file, package / (label + "-LICENSE.txt"))
    shutil.copyfile(root / "freerdp/resources/font/OFL.txt", package / "OpenSans-OFL.txt")
    (package / "sha256").write_text(digest(binary) + "\n")
    package.rename(output)


if __name__ == "__main__":
    if sys.platform != "darwin" or platform.machine() != "x86_64" or len(sys.argv) != 2:
        raise SystemExit("Run on an Intel Mac with a new .local/mac-rdp output path")
    dest = Path(sys.argv[1]).absolute()
    if dest.parts[-2:] not in ((".local", "mac-rdp"), ("ui", "trial-rdp")) or dest.resolve() != dest or dest.exists() or dest.is_symlink():
        raise SystemExit("Use a new, unlinked .local/mac-rdp or ui/trial-rdp directory")
    os.umask(0o077)
    dest.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".build-rdp-") as temp:
        build(Path(temp), dest)
