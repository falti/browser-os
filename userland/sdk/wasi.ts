// Raw WASI preview1 imports: the system call interface of Browser OS.
// Prefer the friendlier wrappers in ./sys.

// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "args_sizes_get")
export declare function args_sizes_get(count: usize, size: usize): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "args_get")
export declare function args_get(argv: usize, buffer: usize): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "proc_exit")
export declare function proc_exit(code: i32): void;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "fd_write")
export declare function fd_write(fd: i32, iovs: usize, iovsLength: i32, written: usize): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "fd_read")
export declare function fd_read(fd: i32, iovs: usize, iovsLength: i32, read: usize): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "fd_close")
export declare function fd_close(fd: i32): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "fd_readdir")
export declare function fd_readdir(fd: i32, buffer: usize, length: i32, cookie: u64, used: usize): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "path_open")
export declare function path_open(
  dirFd: i32,
  dirFlags: i32,
  path: usize,
  pathLength: i32,
  oflags: i32,
  rights: u64,
  inheriting: u64,
  fdFlags: i32,
  result: usize,
): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "path_filestat_get")
export declare function path_filestat_get(
  dirFd: i32,
  flags: i32,
  path: usize,
  pathLength: i32,
  result: usize,
): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "path_create_directory")
export declare function path_create_directory(dirFd: i32, path: usize, pathLength: i32): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "path_remove_directory")
export declare function path_remove_directory(dirFd: i32, path: usize, pathLength: i32): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "path_unlink_file")
export declare function path_unlink_file(dirFd: i32, path: usize, pathLength: i32): i32;
// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "poll_oneoff")
export declare function poll_oneoff(subs: usize, events: usize, count: i32, fired: usize): i32;

// Beyond WASI: what only Browser OS has, in the import module "bos". All return an error
// number like the calls above. Prefer the wrappers in ./sys.

// @ts-ignore: decorator
@external("bos", "sound_play")
export declare function sound_play(tune: usize, tuneLength: i32, channel: i32, wait: i32): i32;
// @ts-ignore: decorator
@external("bos", "sound_stop")
export declare function sound_stop(channel: i32): i32;
// @ts-ignore: decorator
@external("bos", "sound_sample")
export declare function sound_sample(slot: i32, data: usize, length: i32, rate: i32, loop: i32): i32;
// @ts-ignore: decorator
@external("bos", "proc_list")
export declare function proc_list(buffer: usize, size: i32, used: usize): i32;

@external("bos", "pipe_read")
export declare function pipe_read(buffer: usize, size: i32, used: usize): i32;

@external("bos", "pipe_write")
export declare function pipe_write(json: usize, length: i32): i32;
