FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MODELS_DIR=/models PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY djarr_voice ./djarr_voice
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint
RUN useradd --uid 1000 --create-home djarr && mkdir -p /models && chown djarr /models
VOLUME /models
EXPOSE 8020
ENTRYPOINT ["docker-entrypoint"]
CMD ["uvicorn", "djarr_voice.app:app", "--host", "0.0.0.0", "--port", "8020"]
