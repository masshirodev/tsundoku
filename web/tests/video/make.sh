#!/usr/bin/env bash
# Makes this folder's video again (README.md). Needs an ffmpeg with libvpx and libopus.
set -euo pipefail
cd "$(dirname "$0")"
source=(-f lavfi -i "testsrc2=size=640x360:rate=10:duration=60"
	-f lavfi -i "sine=frequency=330:duration=60:sample_rate=48000")
encode=(-c:v libvpx-vp9 -b:v 0 -crf 60 -g 20 -keyint_min 20 -deadline good -cpu-used 4
	-pix_fmt yuv420p -c:a libopus -b:a 12k -ac 1
	-map_metadata -1 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact)
ffmpeg -v error -y "${source[@]}" -vf scale=320:180 "${encode[@]}" -movflags +faststart episode.mp4
for q in 360 180; do
	ffmpeg -v error -y "${source[@]}" -vf "scale=-2:$q" "${encode[@]}" -f hls -hls_time 6 \
		-hls_playlist_type vod -hls_segment_type fmp4 -hls_flags single_file \
		-hls_segment_filename "hls-$q.mp4" "hls-$q.m3u8"
done
