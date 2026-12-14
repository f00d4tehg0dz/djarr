# djarr's Chatterbox voice (MIT, Resemble AI). Optional: the voice sidecar
# falls back to Kokoro whenever this isn't running.
#
#   CPU (default):  docker build services/chatterbox
#   NVIDIA:         docker build --build-arg TORCH_INDEX=https://download.pytorch.org/whl/cu124 services/chatterbox
#   Intel Arc:      docker build -f services/chatterbox/Dockerfile.xpu services/chatterbox
FROM python:3.11-slim-bookworm
ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu
ARG TORCH_VERSION=2.6.0
# Chatterbox source, pinned. Installed without its deps so we skip its Gradio
# demo and keep the torch build picked above.
ARG CHATTERBOX_REF=ab55923c27757c90cfcc407baa57dc25a7d25217
# NUMBA_CACHE_DIR: librosa compiles with numba and caches next to its own
# files by default. The app user (PUID, 568 on TrueNAS) can't write there, so
# every line failed with "cannot cache function ... no locator available".
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    MODELS_DIR=/models HF_HOME=/models/hf CHATTERBOX_DEVICE=auto \
    NUMBA_CACHE_DIR=/tmp/numba
RUN apt-get update && apt-get install -y --no-install-recommends git libsndfile1 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN pip install torch==${TORCH_VERSION} torchaudio==${TORCH_VERSION} --index-url ${TORCH_INDEX}
COPY requirements.txt .
RUN pip install -r requirements.txt \
    && pip install --no-deps "chatterbox-tts @ git+https://github.com/resemble-ai/chatterbox@${CHATTERBOX_REF}" \
    && python -c "import chatterbox.tts_turbo, chatterbox.mtl_tts"
COPY djarr_chatterbox ./djarr_chatterbox
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint
RUN useradd --uid 1000 --create-home djarr && mkdir -p /models && chown djarr /models
VOLUME /models
EXPOSE 8030
ENTRYPOINT ["docker-entrypoint"]
CMD ["uvicorn", "djarr_chatterbox.app:app", "--host", "0.0.0.0", "--port", "8030"]
