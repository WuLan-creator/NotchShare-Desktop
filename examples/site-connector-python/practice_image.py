"""Render a fictional four-digit practice image using only the standard library."""

import base64
import struct
import zlib


GLYPHS = {
    "2": ("01110", "10001", "00001", "00010", "00100", "01000", "11111"),
    "3": ("11110", "00001", "00001", "01110", "00001", "00001", "11110"),
    "4": ("00010", "00110", "01010", "10010", "11111", "00010", "00010"),
    "5": ("11111", "10000", "10000", "11110", "00001", "00001", "11110"),
    "6": ("01110", "10000", "10000", "11110", "10001", "10001", "01110"),
    "7": ("11111", "00001", "00010", "00100", "01000", "01000", "01000"),
    "8": ("01110", "10001", "10001", "01110", "10001", "10001", "01110"),
    "9": ("01110", "10001", "10001", "01111", "00001", "00001", "01110"),
}


def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def render_image(digits):
    scale = 4
    width, height = 108, 44
    background, ink = b"\xe7\xf0\xfa", b"\x14\x2c\x4a"
    pixels = [bytearray(background * width) for _ in range(height)]
    for index, digit in enumerate(digits):
        for row, line in enumerate(GLYPHS[digit]):
            for column, pixel in enumerate(line):
                if pixel == "1":
                    x = 8 + (index * 6 + column) * scale
                    y = 8 + row * scale
                    for scanline in pixels[y:y + scale]:
                        scanline[x * 3:(x + scale) * 3] = ink * scale

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    scanlines = b"".join(b"\x00" + row for row in pixels)
    png = b"\x89PNG\r\n\x1a\n"
    png += png_chunk(b"IHDR", header)
    png += png_chunk(b"IDAT", zlib.compress(scanlines))
    png += png_chunk(b"IEND", b"")
    return {"mime": "image/png", "data": base64.b64encode(png).decode("ascii")}
