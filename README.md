# MSI-Simpler 1.0

[Open MSI-Simpler](https://hare88888888.github.io/MSI-Simpler--mass-spectrometry-analyzer/) · [Windows package and full example data](https://github.com/hare88888888/MSI-Simpler--mass-spectrometry-analyzer/releases) · [Earlier image ROI tool](https://hare88888888.github.io/MSI-Simpler--mass-spectrometry-analyzer/legacy.html)

MSI-Simpler reads a numerical HDI pixel export, computes radial intensity profiles across a fixed array, and groups candidate isotope features within a single slide. The default array contains 38 sample wells, four reference wells and two blank wells. The main application reads selected files in the browser. The legacy tool works with rendered images and is separate from the numerical workflow.

## Try the first slide

- **Quick example** — Click **Try isotope grouping** to run grouping on the [38 × 2,398 response matrix](response_matrix_slide1_paper_2398.csv). This skips pixel screening. The expected output is 2,325 representatives.
- **Complete example** — Download the attached MSI-Simpler Windows ZIP from [Releases](https://github.com/hare88888888/MSI-Simpler--mass-spectrometry-analyzer/releases) and extract it. The automatically generated source archive does not include the full TXT. Choose **Import TXT** in the [web application](https://hare88888888.github.io/MSI-Simpler--mass-spectrometry-analyzer/) and open `Example_Data/20241016_HXZQS 1-39 last_CLMC.txt` from the extracted package. On Windows, you can also run `Launch-MSI-Simpler.cmd` from that package.
- **Browser** — Use a normal Edge or Chrome desktop window. The full example has 55,918 measured pixels and 10,000 features. The image cache requires about 4.5 GB of free browser storage. Serve the source directory over HTTPS or from a local HTTP server on localhost.

## How to read the screening results

| Slide 1 | Archived review | Automatic model |
|---|---:|---:|
| Retained | 2,398 | 2,424 |
| Excluded | 7,602 | 7,576 |
| Single-slide representatives | 2,325 | 2,351 |

**Archived review** is the default for the first slide. The Windows v1.0.0 package calls this mode **Paper reference**. It verifies the complete TXT against 828 block digests, checks the template and label files, and matches the archived rule-guided decisions by feature ID and m/z. Pixel responses, radial profiles and model scores are computed from the imported file. The reference decisions determine the initial selection in this mode.

**Automatic model** uses 15 spatial descriptors and a histogram gradient boosting classifier with a retention threshold of 0.50. Select this mode for another compatible slide before importing the TXT, check the template and click **Start**.

**Model comparison** shows 40 differences between the archived decisions and the model. The model alone retained 33 features and the reference alone retained seven. The full-slide comparison includes training features. The separate held-out assessment used 2,004 features from this slide. Manual changes and original decisions are recorded in the screening export.

The screenshots show the slide under its local filename, "20251016_HXZQS 1-39 last_CLMC.txt". The file distributed with v1.0.0 has the prefix 20241016. Both copies have the same SHA-256 digest listed below.

[Reference view](Paper_reference.png) · [Example disagreement](F962_comparison.png)

## Isotope grouping

The default search considers carbon-13 mass steps for charges 1 and 2, within ±5 ppm. Grouping requires Pearson correlation ≥0.98 and Spearman correlation ≥0.95 across the samples on the slide. The 2,334 representatives in the study were obtained across 114 samples from three slides. The first-slide example groups only the 38 samples on slide 1.

## Files and provenance

- `live-spatial-worker.js`, `spatial.js`, `ml-descriptors.js` and `ml-inference.js` implement pixel processing and model scoring. `ml-model.json` contains the fitted model.
- `paper-reference.js` and `paper-reference.json` validate and apply the archived decisions. The decision notes are English translations of the archived review. The feature IDs, intensities and decisions are unchanged.
- `isotope-core.js` implements grouping. Exported CSV and JSON files record the decisions, mode and parameters.
- SHA-256 of the full TXT is `09abd3e78eecb7c0c9e5edca93f9cc2766ee09901e26c6e6d74381abd697b5d8`.
- Third-party notices are in [JSZip-LICENSE.md](JSZip-LICENSE.md) and [Inter-OFL.txt](Inter-OFL.txt). The original image-analysis interface is preserved in [legacy.html](legacy.html).
