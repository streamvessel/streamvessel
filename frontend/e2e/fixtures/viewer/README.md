Files the viewer-shell spec (`e2e/specs/viewer-shell.spec.ts`) seeds into MiniStack. Small on
purpose; regenerate with ffmpeg if one has to change:

    ffmpeg -f lavfi -i "testsrc2=size=1080x1920:rate=5" -t 1 -c:v libvpx-vp9 -b:v 80k -pix_fmt yuv420p portrait-9x16.webm
    ffmpeg -f lavfi -i "testsrc2=size=1920x1080:rate=5" -t 1 -c:v libvpx-vp9 -b:v 80k -pix_fmt yuv420p landscape-16x9.webm
    ffmpeg -f lavfi -i "color=c=steelblue:size=4000x3000" -frames:v 1 photo-4000x3000.png
    ffmpeg -f lavfi -i "color=c=darkolivegreen:size=6000x4000" -frames:v 1 -q:v 31 photo-6000x4000.jpg
    ffmpeg -f lavfi -i "sine=frequency=440:duration=1" -ar 22050 -ac 1 -c:a libmp3lame -b:a 32k tone.mp3
    ffmpeg -f lavfi -i "sine=frequency=330:duration=1" -ar 22050 -ac 1 -c:a libvorbis -q:a 0 soundtrack.ogg

The videos are full HD on purpose: a small clip is never scaled up, so it fits under any cap
and cannot catch a window that a real clip pushes past the screen. The media is VP9, MP3 and
Vorbis because Playwright's open-source Chromium decodes neither H.264 nor AAC. The `.ogg` holds
no picture: it is what proves a file with no picture gets the audio card, not an empty video box.
The 6000×4000 JPEG is what `image-viewer.spec.ts` fits to a phone and a laptop screen. The PDF is
one hand-written page.

`protected.pdf` (used by `e2e/specs/web/pdf-viewer.spec.ts`) is `makePdf('Opened with the
password')` from `e2e/helpers/pdf.ts`, encrypted with pypdf: AES-128, user password `secret`,
owner password `owner-secret`.

    w = PdfWriter(clone_from=PdfReader('plain.pdf'))
    w.encrypt(user_password='secret', owner_password='owner-secret', algorithm='AES-128')

`xvid-mp3.avi` (used by `e2e/specs/avi-playback.spec.ts`) is Xvid with B-frames and MP3 in AVI,
the common shape of an AVI in the wild, which no browser plays and avbridge decodes in software:

    ffmpeg -f lavfi -i "testsrc2=size=320x240:rate=10" -f lavfi -i "sine=frequency=440:sample_rate=22050" -t 6 -c:v libxvid -b:v 60k -vtag XVID -bf 2 -c:a libmp3lame -ac 1 -b:a 32k xvid-mp3.avi

It runs six seconds for the Next-and-back test, which says why.

`mjpeg-pcm.avi` is a camera's AVI as a Canon writes it: Motion JPEG in full-range yuvj422p and
unsigned 8-bit mono PCM:

    ffmpeg -f lavfi -i "testsrc2=size=320x240:rate=15" -f lavfi -i "sine=frequency=440:sample_rate=11025" -t 1 -c:v mjpeg -q:v 25 -pix_fmt yuvj422p -c:a pcm_u8 -ac 1 mjpeg-pcm.avi

`cinepak.avi` is Cinepak, which our libav build does not decode, so the viewer refuses it rather
than play sound over black:

    ffmpeg -f lavfi -i "testsrc2=size=160x120:rate=5" -t 1 -c:v cinepak cinepak.avi

