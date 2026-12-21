"""Read or change a specific Core Audio output without changing the default device."""
import ctypes as ct
import ctypes.util
from functools import lru_cache


class Address(ct.Structure):
    _fields_ = [('selector', ct.c_uint32), ('scope', ct.c_uint32), ('element', ct.c_uint32)]


def property_address(selector):
    return Address(int.from_bytes(selector, 'big'), int.from_bytes(b'outp', 'big'), 0)


@lru_cache(maxsize=1)
def core_audio():
    library = ct.CDLL(ctypes.util.find_library('CoreAudio'))
    prop = [ct.c_uint32, ct.POINTER(Address)]
    data = prop + [ct.c_uint32, ct.c_void_p]
    library.AudioObjectHasProperty.argtypes = prop
    library.AudioObjectHasProperty.restype = ct.c_ubyte
    library.AudioObjectGetPropertyData.argtypes = data + [ct.POINTER(ct.c_uint32), ct.c_void_p]
    library.AudioObjectSetPropertyData.argtypes = data + [ct.c_uint32, ct.c_void_p]
    library.AudioObjectIsPropertySettable.argtypes = prop + [ct.POINTER(ct.c_ubyte)]
    return library


def volume(device_id, percent=None):
    device = int(device_id)
    ca = core_audio()

    def writable(address):
        result = ct.c_ubyte()
        return (ca.AudioObjectHasProperty(device, ct.byref(address))
                and ca.AudioObjectIsPropertySettable(device, ct.byref(address), ct.byref(result)) == 0
                and bool(result.value))

    def read(address, value):
        size = ct.c_uint32(ct.sizeof(value))
        if ca.AudioObjectGetPropertyData(device, ct.byref(address), 0, None, ct.byref(size), ct.byref(value)):
            raise OSError('Could not read the Mac Studio speaker volume.')
        return value.value

    def write(address, value):
        if ca.AudioObjectSetPropertyData(device, ct.byref(address), 0, None, ct.sizeof(value), ct.byref(value)):
            raise OSError('Could not change the Mac Studio speaker volume.')

    level = next((a for a in map(property_address, (b'vmvc', b'volm')) if writable(a)), None)
    if level is None:
        raise OSError('The built-in Mac Studio speaker has no adjustable output level.')
    mute = property_address(b'mute')
    has_mute = ca.AudioObjectHasProperty(device, ct.byref(mute))
    if percent is not None:
        if percent == 0 and writable(mute):
            write(mute, ct.c_uint32(1))
        else:
            write(level, ct.c_float(percent / 100))
            if percent and has_mute and read(mute, ct.c_uint32()):
                write(mute, ct.c_uint32(0))
    return 0 if has_mute and read(mute, ct.c_uint32()) else round(100 * read(level, ct.c_float()))
