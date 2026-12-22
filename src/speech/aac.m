#include <AudioToolbox/AudioToolbox.h>

OSStatus reader_aac_create(const UInt8 *path, CFIndex length, UInt32 rate, ExtAudioFileRef *out) {
    AudioStreamBasicDescription aac = {
        .mSampleRate = rate,
        .mFormatID = kAudioFormatMPEG4AAC,
        .mChannelsPerFrame = 1,
    };
    UInt32 size = sizeof(aac);
    OSStatus status = AudioFormatGetProperty(kAudioFormatProperty_FormatInfo, 0, NULL, &size, &aac);
    if (status) return status;

    CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, path, length, false);
    if (!url) return paramErr;
    ExtAudioFileRef file = NULL;
    status = ExtAudioFileCreateWithURL(url, kAudioFileM4AType, &aac, NULL,
                                       kAudioFileFlags_EraseFile, &file);
    CFRelease(url);
    if (status) return status;

    AudioStreamBasicDescription pcm = {
        .mSampleRate = rate,
        .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kAudioFormatFlagsNativeFloatPacked,
        .mBytesPerPacket = sizeof(float),
        .mFramesPerPacket = 1,
        .mBytesPerFrame = sizeof(float),
        .mChannelsPerFrame = 1,
        .mBitsPerChannel = 32,
    };
    status = ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, sizeof(pcm), &pcm);
    if (status) goto fail;
    AudioConverterRef converter = NULL;
    size = sizeof(converter);
    status = ExtAudioFileGetProperty(file, kExtAudioFileProperty_AudioConverter, &size, &converter);
    if (status) goto fail;
    UInt32 bitrate = 64000;
    status = AudioConverterSetProperty(converter, kAudioConverterEncodeBitRate, sizeof(bitrate), &bitrate);
    if (status) goto fail;
    // Resynchronize the file format after changing the converter's bitrate.
    CFArrayRef config = NULL;
    status = ExtAudioFileSetProperty(file, kExtAudioFileProperty_ConverterConfig, sizeof(config), &config);
    if (status) goto fail;
    *out = file;
    return noErr;
fail:
    ExtAudioFileDispose(file);
    return status;
}

OSStatus reader_aac_write(ExtAudioFileRef file, const float *samples, UInt32 frames) {
    AudioBufferList buffers = {
        .mNumberBuffers = 1,
        .mBuffers = {{1, frames * (UInt32)sizeof(float), (void *)samples}},
    };
    return ExtAudioFileWrite(file, frames, &buffers);
}
