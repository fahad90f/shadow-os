// SPDX-License-Identifier: GPL-3.0-or-later
//
// Test double (not installed) of the PipeWire stream KWin produces for a
// screencast, for sessions where KWin cannot provide one (it needs OpenGL
// compositing). Offers what KWin offers: 32-bit BGRx/BGRA/RGBx/RGBA frames in
// shared memory that it allocates itself, one memfd per buffer, a
// variable frame rate (framerate 0/1 with a maxFramerate), and new frames as
// the picture changes: here a square moving over a gradient, 30 times a second.
// Prints the PipeWire node id on stdout once the stream exists; the recorder
// is pointed at it with SHADOW_SCREENSHOT_RECORD_NODE.
//
//   shadow-screenshot-fakescreencast [WIDTH HEIGHT]
#define _GNU_SOURCE     // memfd_create, file sealing
#include <pipewire/pipewire.h>
#include <spa/param/video/format-utils.h>

#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#define BPP 4
#define FPS 30

struct data {
    struct pw_main_loop *loop;
    struct spa_source *timer;
    struct pw_stream *stream;
    struct spa_hook listener;
    struct spa_video_info_raw format;
    uint32_t width, height;
    int32_t stride;
    uint32_t frame;
    int announced;
};

static void paint(struct data *d, uint8_t *p)
{
    const uint32_t w = d->format.size.width, h = d->format.size.height;
    const uint32_t side = h / 4;
    const uint32_t span = w > side ? w - side : 1;
    const uint32_t pos = (d->frame * 8) % (2 * span);
    const uint32_t sx = pos < span ? pos : 2 * span - pos;
    const uint32_t sy = (h - side) / 2;
    // Byte order in memory: B,G,R,x for BGRx/BGRA, R,G,B,x for RGBx/RGBA.
    const int rgb = d->format.format == SPA_VIDEO_FORMAT_RGBx || d->format.format == SPA_VIDEO_FORMAT_RGBA;
    for (uint32_t y = 0; y < h; ++y) {
        uint8_t *row = p + (size_t)y * d->stride;
        for (uint32_t x = 0; x < w; ++x) {
            uint8_t *px = row + (size_t)x * BPP;
            const int inside = x >= sx && x < sx + side && y >= sy && y < sy + side;
            const uint8_t b = inside ? 0x4d : (uint8_t)(64 + 128 * x / w);
            const uint8_t g = inside ? 0x48 : (uint8_t)(32 + 96 * y / h);
            const uint8_t r = inside ? 0xe5 : 0x30;
            px[0] = rgb ? r : b;
            px[1] = g;
            px[2] = rgb ? b : r;
            px[3] = 0xff;
        }
    }
}

static void on_timeout(void *userdata, uint64_t expirations)
{
    (void)expirations;
    struct data *d = userdata;
    struct pw_buffer *b = pw_stream_dequeue_buffer(d->stream);
    if (!b)
        return;
    struct spa_buffer *buf = b->buffer;
    if (buf->datas[0].data) {
        paint(d, buf->datas[0].data);
        buf->datas[0].chunk->offset = 0;
        buf->datas[0].chunk->size = d->stride * d->format.size.height;
        buf->datas[0].chunk->stride = d->stride;
    }
    pw_stream_queue_buffer(d->stream, b);
    d->frame++;
}

static void on_state_changed(void *userdata, enum pw_stream_state old, enum pw_stream_state state, const char *error)
{
    (void)old;
    struct data *d = userdata;
    struct pw_loop *loop = pw_main_loop_get_loop(d->loop);
    if (state == PW_STREAM_STATE_ERROR) {
        fprintf(stderr, "fakescreencast: stream error: %s\n", error ? error : "?");
        pw_main_loop_quit(d->loop);
        return;
    }
    if (state == PW_STREAM_STATE_PAUSED && !d->announced) {
        printf("%u\n", pw_stream_get_node_id(d->stream));
        fflush(stdout);
        d->announced = 1;
    }
    if (state == PW_STREAM_STATE_STREAMING) {
        struct timespec first = {0, 1}, interval = {0, 1000000000 / FPS};
        pw_loop_update_timer(loop, d->timer, &first, &interval, false);
    } else {
        pw_loop_update_timer(loop, d->timer, NULL, NULL, false);
    }
}

static void on_param_changed(void *userdata, uint32_t id, const struct spa_pod *param)
{
    struct data *d = userdata;
    if (!param || id != SPA_PARAM_Format)
        return;
    if (spa_format_video_raw_parse(param, &d->format) < 0)
        return;
    d->stride = SPA_ROUND_UP_N(d->format.size.width * BPP, 4);
    uint8_t buffer[1024];
    struct spa_pod_builder b = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
    const struct spa_pod *params[1];
    params[0] = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_ParamBuffers, SPA_PARAM_Buffers,
        SPA_PARAM_BUFFERS_buffers, SPA_POD_CHOICE_RANGE_Int(4, 2, 16),
        SPA_PARAM_BUFFERS_blocks, SPA_POD_Int(1),
        SPA_PARAM_BUFFERS_size, SPA_POD_Int(d->stride * (int32_t)d->format.size.height),
        SPA_PARAM_BUFFERS_stride, SPA_POD_Int(d->stride),
        // Shared memory as memfd, as KWin sends it (never plain pointers).
        SPA_PARAM_BUFFERS_dataType, SPA_POD_CHOICE_FLAGS_Int(1 << SPA_DATA_MemFd));
    pw_stream_update_params(d->stream, params, 1);
}

// Like KWin (PW_STREAM_FLAG_ALLOC_BUFFERS): every buffer is a memfd of its own.
static void on_add_buffer(void *userdata, struct pw_buffer *buffer)
{
    struct data *d = userdata;
    struct spa_data *sd = buffer->buffer->datas;
    if (!(sd[0].type & (1 << SPA_DATA_MemFd)))
        return;
    const size_t size = (size_t)d->stride * d->format.size.height;
    const int fd = memfd_create("shadow-fake-screencast", MFD_CLOEXEC | MFD_ALLOW_SEALING);
    if (fd < 0 || ftruncate(fd, (off_t)size) < 0) {
        fprintf(stderr, "fakescreencast: cannot create a buffer\n");
        if (fd >= 0)
            close(fd);
        return;
    }
    fcntl(fd, F_ADD_SEALS, F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL);
    void *map = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (map == MAP_FAILED) {
        close(fd);
        return;
    }
    sd[0].type = SPA_DATA_MemFd;
    sd[0].flags = SPA_DATA_FLAG_READWRITE | SPA_DATA_FLAG_MAPPABLE;
    sd[0].fd = fd;
    sd[0].mapoffset = 0;
    sd[0].maxsize = (uint32_t)size;
    sd[0].data = map;
}

static void on_remove_buffer(void *userdata, struct pw_buffer *buffer)
{
    (void)userdata;
    struct spa_data *sd = buffer->buffer->datas;
    if (sd[0].type == SPA_DATA_MemFd && sd[0].data) {
        munmap(sd[0].data, sd[0].maxsize);
        close((int)sd[0].fd);
        sd[0].data = NULL;
    }
}

static const struct pw_stream_events stream_events = {
    PW_VERSION_STREAM_EVENTS,
    .state_changed = on_state_changed,
    .param_changed = on_param_changed,
    .add_buffer = on_add_buffer,
    .remove_buffer = on_remove_buffer,
};

static void on_signal(void *userdata, int signal_number)
{
    (void)signal_number;
    struct data *d = userdata;
    pw_main_loop_quit(d->loop);
}

int main(int argc, char *argv[])
{
    struct data d;
    memset(&d, 0, sizeof d);
    d.width = argc > 2 ? (uint32_t)atoi(argv[1]) : 640;
    d.height = argc > 2 ? (uint32_t)atoi(argv[2]) : 360;
    if (d.width < 16 || d.height < 16 || d.width > 7680 || d.height > 4320) {
        fprintf(stderr, "usage: shadow-screenshot-fakescreencast [WIDTH HEIGHT]\n");
        return 2;
    }

    pw_init(&argc, &argv);
    d.loop = pw_main_loop_new(NULL);
    struct pw_loop *loop = pw_main_loop_get_loop(d.loop);
    pw_loop_add_signal(loop, SIGINT, on_signal, &d);
    pw_loop_add_signal(loop, SIGTERM, on_signal, &d);
    d.timer = pw_loop_add_timer(loop, on_timeout, &d);

    d.stream = pw_stream_new_simple(loop, "shadow-fake-screencast",
        pw_properties_new(PW_KEY_MEDIA_CLASS, "Video/Source", PW_KEY_MEDIA_ROLE, "Screen", NULL),
        &stream_events, &d);

    uint8_t buffer[1024];
    struct spa_pod_builder b = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
    struct spa_rectangle size = SPA_RECTANGLE(d.width, d.height);
    struct spa_fraction variable = SPA_FRACTION(0, 1), slowest = SPA_FRACTION(1, 1), fastest = SPA_FRACTION(FPS, 1);
    const struct spa_pod *params[1];
    params[0] = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_Format, SPA_PARAM_EnumFormat,
        SPA_FORMAT_mediaType, SPA_POD_Id(SPA_MEDIA_TYPE_video),
        SPA_FORMAT_mediaSubtype, SPA_POD_Id(SPA_MEDIA_SUBTYPE_raw),
        SPA_FORMAT_VIDEO_format, SPA_POD_CHOICE_ENUM_Id(5, SPA_VIDEO_FORMAT_BGRx, SPA_VIDEO_FORMAT_BGRx, SPA_VIDEO_FORMAT_BGRA,
                                                        SPA_VIDEO_FORMAT_RGBx, SPA_VIDEO_FORMAT_RGBA),
        SPA_FORMAT_VIDEO_size, SPA_POD_Rectangle(&size),
        SPA_FORMAT_VIDEO_framerate, SPA_POD_Fraction(&variable),
        SPA_FORMAT_VIDEO_maxFramerate, SPA_POD_CHOICE_RANGE_Fraction(&fastest, &slowest, &fastest));

    if (pw_stream_connect(d.stream, PW_DIRECTION_OUTPUT, PW_ID_ANY,
                          PW_STREAM_FLAG_DRIVER | PW_STREAM_FLAG_ALLOC_BUFFERS, params, 1) < 0) {
        fprintf(stderr, "fakescreencast: cannot connect to PipeWire\n");
        return 1;
    }
    pw_main_loop_run(d.loop);
    pw_stream_destroy(d.stream);
    pw_main_loop_destroy(d.loop);
    pw_deinit();
    return 0;
}
