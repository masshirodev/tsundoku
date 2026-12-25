# Made-up comics in formats other than ZIP

Small comics that the archive tests read: `tests/archive.spec.ts`, `tests/comics-import-db.spec.ts`,
`tests/folder-import-db.spec.ts` and `web/tests/folder.e2e.ts`. `make.ts` writes them, using sharp for the pages,
bsdtar (libarchive) to pack them, `pdf.ts` to write the PDFs, and qpdf, opj_compress (OpenJPEG) and ImageMagick for what
a PDF holds. The committed files are what the tests read, so a machine without those tools can still run them. To make them again, run this from the repository's root and commit what it writes:

```sh
node --experimental-strip-types tests/fixtures/formats/make.ts
```

The titles are invented. Every page is a flat colour 40 by 60 pixels, the size the web tests wait for an image to draw
at. The tar headers name `reader` as the owner (`--uid 0 --gid 0 --uname reader --gname reader`), because a tar records
its writer's user name otherwise.

| File                     | What it is                                                                                                                                                                                                            | What reads it for                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `paper-lantern.cb7`      | 7z, LZMA (most writers' default). Holds `ComicInfo.xml` (Series Paper Lantern, Number 3, Title The Long Wick), the pages `Paper Lantern 03/10.png`, `2.jpg` and `1.png`, `notes.txt`, and a `__MACOSX` resource fork. | Natural page order, the ComicInfo read as a CBZ's is, and what isn't a page left out. |
| `method-*.cb7`           | One page under each method this bsdtar writes: `copy`, `deflate`, `bzip2`, `lzma2` and `ppmd`.                                                                                                                        | Every method decodes.                                                                 |
| `cut-short.cb7`          | The first 60% of `paper-lantern.cb7`, like a copy that stopped partway.                                                                                                                                               | It is refused as damaged, never read as an empty comic.                               |
| `hostile.cb7`            | Members named `../../up.png` and `/tmp/abs.png`, `link.png` as a symlink to `../../outside.png`, and `ok.png`.                                                                                                        | No name reaches the disk outside the cache folder, and a link is never a page.        |
| `paper-lantern.cbt`      | A GNU tar (`.cbt`) whose folder name is longer than ustar's 100 bytes, with `ComicInfo.xml` and two pages.                                                                                                            | A tar reads as a 7z does, long names included.                                        |
| `tide-charts.pdf`        | Three pages of 200 by 300 points, each one JPEG drawn over the whole page, as scanners and img2pdf write them: red, green, blue.                                                                                      | Each page is taken as its JPEG's own bytes, in page order.                            |
| `tide-charts-objstm.pdf` | `tide-charts.pdf` through `qpdf --object-streams=generate`: its objects in object streams, its cross-reference a stream.                                                                                              | Object streams and cross-reference streams read as a table does.                      |
| `locked.pdf`             | `tide-charts.pdf` locked by qpdf, AES-256, user password `reader`.                                                                                                                                                    | It is refused as locked before anything is written.                                   |
| `owner-password.pdf`     | `tide-charts.pdf` encrypted by qpdf, AES-256, with an owner password alone (`--encrypt "" owner 256`): its user password is empty, so every viewer opens it without asking.                                           | A tab draws every page; a computer says encrypted, never locked.                      |
| `owner-password-r*.pdf`  | The same under the standard security handler's older revisions: `r2` (RC4, 40 bits), `r3` (RC4, 128), `r4` (AES-128) and `r5` (AES-256, `--force-R5`).                                                                | A computer says each is encrypted, never locked.                                      |
| `locked-r*.pdf`          | `locked.pdf` (user password `reader`) under the same four revisions.                                                                                                                                                  | A computer says each is locked.                                                       |
| `cut-short.pdf`          | The first 70% of `tide-charts.pdf`: its cross-reference is gone.                                                                                                                                                      | It is refused as damaged, never repaired.                                             |
| `mixed.pdf`              | A JPEG page, a page of two filled rectangles (a yellow block on blue), and a JPEG page with `/Rotate 90`.                                                                                                             | The first is taken; the other two are drawn, the turned one turned.                   |
| `fax-and-jpx.pdf`        | A JPEG 2000 page of yellow (opj_compress) and a CCITT Group 4 page, black above and white below (ImageMagick's raw Group 4, `/BlackIs1 true`).                                                                        | pdf.js decodes both with the WebAssembly the build carries.                           |

`rar.ts` is not a file but a writer: nothing free makes a RAR, so it writes RAR 5 and RAR 4 of stored members by hand,
in the spec that needs one (`rarArchive`, `rar5`, `rar4`). A compressed RAR can't be made on a machine without WinRAR.

`pdf.ts` writes a PDF of made-up pages by hand (`writePdf`): its objects, its cross-reference table and every offset.
`make.ts` uses it for the PDFs above, and `tests/archive.spec.ts` for each case of the picture rule, giving the part a
case changes instead (the content, the turn, the picture's dictionary, the boxes, the annotations).
