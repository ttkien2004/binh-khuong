FROM python:3.12-slim

WORKDIR /app

# Cài thư viện hệ thống cần thiết cho Pillow (JPEG/PNG/WebP)
RUN apt-get update && apt-get install -y --no-install-recommends \
    libjpeg62-turbo-dev \
    zlib1g-dev \
    libwebp-dev \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

ENV PORT=5000
ENV FLASK_DEBUG=false
EXPOSE 5000

CMD ["python", "app.py"]