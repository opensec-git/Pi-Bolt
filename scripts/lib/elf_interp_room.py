#!/usr/bin/env python3
"""Gives a 64-bit ELF executable's loader path (PT_INTERP) room for a longer one, which install.sh writes over it in Termux
(set_interpreter: $PREFIX/glibc/lib/ld-linux-aarch64.so.1), without moving anything else in the file.

  elf_interp_room.py EXECUTABLE [LOADER]

The path is written again with 200 more slashes, which name the same file, in the padding after a loaded read-only segment (the
first that has some: --trim splits the read-only part into several). That segment is made that much longer (glibc's loader reads
its own path from memory), and PT_INTERP and the .interp section point there. Nothing is done when the path has the room already.
With LOADER, that path is then written over it (nix/package.nix: glibc's loader in the Nix store, on x86-64 too). Any other layout
is an error: exit status 1, and the file stays as it was.
"""

import struct
import sys

PT_LOAD, PT_INTERP, PF_R = 1, 3, 4
SLASHES = 200
PAGE = 65536  # (the largest of ARM64 kernels)


def widen(data: bytearray) -> str:
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        raise ValueError("not a 64-bit little-endian ELF file")
    phoff, shoff = struct.unpack_from("<QQ", data, 32)
    phentsize, phnum, shentsize, shnum = struct.unpack_from("<HHHH", data, 54)
    # type, flags, offset, vaddr, paddr, filesz, memsz, align
    headers = [(phoff + i * phentsize, list(struct.unpack_from("<IIQQQQQQ", data, phoff + i * phentsize))) for i in range(phnum)]
    interps = [h for h in headers if h[1][0] == PT_INTERP]
    if len(interps) != 1:
        raise ValueError("no loader path (PT_INTERP)")
    at, interp = interps[0]
    path = bytes(data[interp[2] : interp[2] + interp[5]]).rstrip(b"\0")
    if interp[5] > SLASHES:
        return f"the loader path has room already ({interp[5]} bytes)"
    if not path.startswith(b"/"):
        raise ValueError(f"unexpected loader path {path!r}")
    directory, name = path.rsplit(b"/", 1)
    wide = directory + b"/" * (SLASHES + 1) + name + b"\0"

    room = wide.ljust((len(wide) + 7) // 8 * 8, b"\0")
    loads = sorted((h for h in headers if h[1][0] == PT_LOAD), key=lambda h: h[1][3])
    for (load_at, load), (_, following) in zip(loads, loads[1:]):
        end = load[2] + load[5]
        if load[1] != PF_R or load[5] != load[6]:
            continue
        # Nothing in the file (another segment's bytes, the section headers) and nothing in memory is in the new bytes.
        after = [h[1][2] for h in headers if h[1][5] and h[1][2] >= end] + [len(data)] + ([shoff] if shoff >= end else [])
        if end + len(room) > min(after) or any(data[end : end + len(room)]):
            continue
        if load[3] + load[6] + len(room) <= following[3] // PAGE * PAGE:
            break
    else:
        raise ValueError("no free bytes after a read-only segment")
    address = load[3] + load[5]

    data[end : end + len(room)] = room
    load[5] += len(room)
    load[6] += len(room)
    struct.pack_into("<IIQQQQQQ", data, load_at, *load)
    struct.pack_into("<IIQQQQQQ", data, at, PT_INTERP, interp[1], end, address, address, len(wide), len(wide), interp[7])
    for i in range(shnum if shoff else 0):
        section = shoff + i * shentsize  # name, type, flags, addr, offset, size
        _, _, _, _, offset, size = struct.unpack_from("<IIQQQQ", data, section)
        if offset == interp[2] and size == interp[5]:
            struct.pack_into("<QQQ", data, section + 16, address, end, len(wide))
    return f"the loader path has room for another ({len(wide)} bytes at {end:#x})"


def set_loader(data: bytearray, loader: bytes) -> str:
    phoff, phentsize, phnum = *struct.unpack_from("<Q", data, 32), *struct.unpack_from("<HH", data, 54)
    for i in range(phnum):
        kind, _, offset, _, _, size = struct.unpack_from("<IIQQQQ", data, phoff + i * phentsize)
        if kind == PT_INTERP:
            break
    if len(loader) >= size:
        raise ValueError(f"no room for the loader path {loader.decode()} ({size} bytes)")
    data[offset : offset + size] = loader.ljust(size, b"\0")
    return f"the loader is {loader.decode()}"


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print(__doc__, file=sys.stderr)
        return 2
    with open(sys.argv[1], "rb") as file:
        data = bytearray(file.read())
    before = bytes(data)
    try:
        said = widen(data)
        if len(sys.argv) == 3:
            said = set_loader(data, sys.argv[2].encode())
    except (ValueError, struct.error) as error:
        print(f"{sys.argv[1]}: {error}", file=sys.stderr)
        return 1
    if data != before:
        with open(sys.argv[1], "r+b") as file:  # (In place: the file keeps its mode.)
            file.write(data)
    print(said)
    return 0


if __name__ == "__main__":
    sys.exit(main())
