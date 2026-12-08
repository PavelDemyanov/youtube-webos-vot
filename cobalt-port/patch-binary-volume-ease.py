#!/usr/bin/env python3
"""Apply patches/0002 (volume with an easing type) to an already built Cobalt binary.

On the LG G5 (webOS 11) the shared Starfish pipeline ignores {"volume":N}: the volume
of the original video only changes when the payload carries "ease" with type "Linear".
The source fix is patches/0002-webos-starfish-volume-ease.patch; this script applies the
same change to the 101.5.2 release binary for TVs where Cobalt cannot be rebuilt.

It writes the new format string into the zero padding after .eh_frame, grows the R+X
LOAD segment to cover it, and repoints the single literal-pool word that
`ldr r1, [pc, #0x1dc]` (before StarfishMediaAPIs::setVolume) loads. Every location is
checked first: any other binary is refused.

    python3 cobalt-port/patch-binary-volume-ease.py <cobalt from the TV> <output>
"""
import hashlib
import struct
import sys

SOURCE_SHA256 = '06efd9b965fcd6f3e726a2c6c6197fb547a5da1f1ee90a8c56be0336c8441f84'  # 101.5.2
OLD_FORMAT = b'{"volume":%d}\x00'
OLD_FORMAT_OFFSET = 0x1454161
OLD_FORMAT_VADDR = 0x01464161
NEW_FORMAT = b'{"volume":%d,"ease":{"duration":50,"type":"Linear"}}\x00'
LITERAL_OFFSET = 0x1201DB4  # literal pool word of the volume FormatString call
PADDING = (0x16E7594, 0x16E7C0C)  # end of .eh_frame .. start of .init_array in the file
NEW_FORMAT_OFFSET = 0x16E75A0
RW_SEGMENT_VADDR = 0x16F8C0C


def main(src, dst):
    data = bytearray(open(src, 'rb').read())
    if hashlib.sha256(data).hexdigest() != SOURCE_SHA256:
        sys.exit('not the 101.5.2 Cobalt binary this patch was made for')
    assert data[OLD_FORMAT_OFFSET:OLD_FORMAT_OFFSET + len(OLD_FORMAT)] == OLD_FORMAT
    assert struct.unpack_from('<I', data, LITERAL_OFFSET)[0] == OLD_FORMAT_VADDR
    assert not any(data[PADDING[0]:PADDING[1]])

    phoff, = struct.unpack_from('<I', data, 0x1C)
    phentsize, phnum = struct.unpack_from('<HH', data, 0x2A)
    for i in range(phnum):
        entry = phoff + i * phentsize
        p_type, p_offset, p_vaddr, _, p_filesz, p_memsz, p_flags, _ = struct.unpack_from('<8I', data, entry)
        if p_type == 1 and p_flags == 5:  # PT_LOAD, R+X
            break
    else:
        sys.exit('no R+X LOAD segment')
    assert (p_offset, p_vaddr, p_filesz, p_memsz) == (0, 0x10000, PADDING[0], PADDING[0])

    end = NEW_FORMAT_OFFSET + len(NEW_FORMAT)
    new_vaddr = p_vaddr + NEW_FORMAT_OFFSET
    assert end <= PADDING[1] and p_vaddr + end < RW_SEGMENT_VADDR
    data[NEW_FORMAT_OFFSET:end] = NEW_FORMAT
    size = (end + 3) & ~3
    struct.pack_into('<II', data, entry + 16, size, size)
    struct.pack_into('<I', data, LITERAL_OFFSET, new_vaddr)

    open(dst, 'wb').write(data)
    print(f'{dst}: volume payload at {new_vaddr:#x}, sha256 {hashlib.sha256(data).hexdigest()}')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
