# UIDAI Secure QR certificate (ops installs it; never committed)

Put UIDAI's published Aadhaar Secure QR signing certificate here (PEM or DER, e.g. `uidai_offline_publickey.cer`), then
set in `.env`:

    AADHAAR_QR_CERT_PEM_PATH_DOCKER=/etc/mmgc/uidai/uidai_offline_publickey.cer

Compose mounts this folder read-only into the web container at `/etc/mmgc/uidai`. Several files (rotation): give a
comma-separated list. The app never downloads the certificate. Without one, scanned QRs read as "not verified
(certificate not installed)". The committed test signer is refused in production.
