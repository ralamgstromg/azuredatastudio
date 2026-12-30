declare module 'mkdirp' {
	interface MkdirpOptions {
		mode?: string | number;
	}
	function mkdirp(dir: string, options?: MkdirpOptions): Promise<string | undefined>;
	namespace mkdirp {
		function sync(dir: string, options?: MkdirpOptions): string | undefined;
	}
	export = mkdirp;
}
