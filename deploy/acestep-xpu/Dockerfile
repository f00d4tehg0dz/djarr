# ACE-Step 1.5 for Intel Arc GPUs (Alchemist and Battlemage, e.g. A770, B570,
# B580), using PyTorch's XPU build. Same REST API as the NVIDIA image, so the
# console's AI music engine URL works the same way.
#
# Needs the GPU passed in with devices: /dev/dri (it runs as root, so no group
# setup). See deploy/truenas/docker-compose.yaml.
#
#   docker build -t djarr-acestep-xpu deploy/acestep-xpu
FROM ubuntu:24.04

ARG ACESTEP_REF=v0.1.8
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8

# Intel's GPU user-space drivers (Level Zero + OpenCL). The kobuk-team PPA is
# what Intel points Ubuntu 24.04 users at, and it's new enough for Battlemage.
RUN apt-get update \
 && apt-get install -y --no-install-recommends software-properties-common gpg-agent ca-certificates \
 && add-apt-repository -y ppa:kobuk-team/intel-graphics \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      libze-intel-gpu1 libze1 intel-opencl-icd clinfo intel-gsc \
      python3 python3-venv python3-dev build-essential git curl \
      ffmpeg libsndfile1 \
 && rm -rf /var/lib/apt/lists/*

RUN git clone --depth 1 --branch "${ACESTEP_REF}" https://github.com/ace-step/ACE-Step-1.5.git /app
WORKDIR /app

# PyTorch for XPU first, pinned so nothing after it can swap in a CUDA or
# mismatched build, then ACE-Step's own list for Intel, then the package itself without its CUDA pins. nano-vllm
# and torchcodec are CUDA-only, and lycoris (LoRA only) goes in without its
# deps because it otherwise fights the XPU torch pin; ACE-Step falls back to plain PyTorch and
# soundfile without them.
ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH
RUN python3 -m venv /opt/venv \
 && pip install --no-cache-dir --upgrade pip \
 && pip install --no-cache-dir torch torchaudio torchvision --index-url https://download.pytorch.org/whl/xpu \
 && pip freeze | grep -E "^(torch|torchaudio|torchvision)==" > /tmp/torch-pins.txt \
 && pip install --no-cache-dir -c /tmp/torch-pins.txt -r requirements-xpu.txt \
 && pip install --no-cache-dir --only-binary=setuptools -c /tmp/torch-pins.txt diskcache toml typer-slim "pytorch-wavelets>=1.3.0" "pywavelets>=1.9.0" "setuptools<72" \
 && pip install --no-cache-dir --no-deps lycoris-lora \
 && pip install --no-cache-dir --no-deps -e . \
 && python -c "import torch, torchaudio, acestep.api_server; print('torch', torch.__version__, 'xpu built:', hasattr(torch, 'xpu'))"

RUN mkdir -p /app/checkpoints /app/output
COPY entrypoint.sh /usr/local/bin/acestep-xpu
RUN chmod +x /usr/local/bin/acestep-xpu

ENV ACESTEP_API_HOST=0.0.0.0 \
    ACESTEP_API_PORT=8001 \
    ACESTEP_INIT_SERVICE=true \
    ACESTEP_CONFIG_PATH=acestep-v15-turbo \
    ACESTEP_LM_MODEL_PATH=acestep-5Hz-lm-0.6B \
    ACESTEP_DEVICE=auto \
    ACESTEP_INIT_LLM=true \
    ACESTEP_LM_BACKEND=pt \
    ACESTEP_LLM_BACKEND=pt \
    PYTORCH_DEVICE=xpu \
    TORCH_COMPILE_BACKEND=eager \
    SYCL_CACHE_PERSISTENT=1 \
    SYCL_PI_LEVEL_ZERO_USE_IMMEDIATE_COMMANDLISTS=1 \
    TOKENIZERS_PARALLELISM=false

EXPOSE 8001
HEALTHCHECK --interval=60s --timeout=10s --start-period=300s --retries=3 \
  CMD curl -sf http://localhost:8001/health > /dev/null || exit 1
ENTRYPOINT ["acestep-xpu"]
