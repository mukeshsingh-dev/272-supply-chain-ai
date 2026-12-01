"""Object storage for raw feeds, manifests and model artifacts.

LocalStore writes under a directory for local runs; S3Store writes to a bucket on AWS. Both expose
the same put/get/exists/delete methods on slash-separated keys (for example
``raw/sales/2026-11-30.csv.gz``), so callers pick a backend with ``make_store`` and never branch.
"""

import hashlib
import os
from pathlib import Path


class LocalStore:
    """Stores each key as a file under ``root``, creating parent directories as needed."""

    def __init__(self, root: str | Path):
        self.root = Path(root)

    def put(self, key: str, data: bytes) -> str:
        """Write ``data`` at ``key`` and return its SHA-256 hex digest for manifests."""
        path = self.root / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return sha256(data)

    def get(self, key: str) -> bytes:
        return (self.root / key).read_bytes()

    def exists(self, key: str) -> bool:
        return (self.root / key).exists()

    def delete(self, key: str) -> None:
        path = self.root / key
        if path.exists():
            path.unlink()


class S3Store:
    """Stores keys in an S3 bucket, optionally under a prefix, with server-side encryption."""

    def __init__(self, bucket: str, prefix: str = ""):
        # Imported here so local runs and tests do not need boto3 installed.
        import boto3

        self.bucket, self.prefix, self.client = bucket, prefix.strip("/"), boto3.client("s3")

    def _key(self, key: str) -> str:
        return f"{self.prefix}/{key}".strip("/")

    def put(self, key: str, data: bytes) -> str:
        self.client.put_object(
            Bucket=self.bucket, Key=self._key(key), Body=data, ServerSideEncryption="AES256"
        )
        return sha256(data)

    def get(self, key: str) -> bytes:
        return self.client.get_object(Bucket=self.bucket, Key=self._key(key))["Body"].read()

    def exists(self, key: str) -> bool:
        # HEAD is cheaper than GET; any client error (including 404) counts as missing.
        try:
            self.client.head_object(Bucket=self.bucket, Key=self._key(key))
            return True
        except self.client.exceptions.ClientError:
            return False

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=self._key(key))


def make_store(root: str | Path):
    """Return the store selected by ``STORE`` (``local`` by default, or ``s3``).

    ``root`` is only used by the local backend; S3 reads ``S3_BUCKET`` and optional ``S3_PREFIX``.
    """
    backend = os.getenv("STORE", "local").lower()
    if backend == "s3":
        bucket = os.environ["S3_BUCKET"]
        return S3Store(bucket, os.getenv("S3_PREFIX", ""))
    if backend != "local":
        raise ValueError(f"Unsupported STORE backend: {backend}")
    return LocalStore(root)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()
