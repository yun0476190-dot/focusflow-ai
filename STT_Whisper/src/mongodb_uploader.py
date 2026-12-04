"""Writes chunks (+ optional parent summaries) to MongoDB under the embedding contract.

Replacement is atomic per video from the reader's point of view: new chunks are upserted
first, then chunks of the same video that are not part of this run are removed.
"""
from __future__ import annotations

from datetime import datetime, timezone

from config import Settings
from embedding import embed_documents


def chunk_id(video_id: str, index: int) -> str:
    return f"{video_id}_c{index:04d}"


def segment_documents(video_id: str, course_id: str, chunks: list[dict], vectors: list[list[float]], settings: Settings) -> list[dict]:
    from bson import ObjectId

    now = datetime.now(timezone.utc)
    docs = []
    for chunk, vector in zip(chunks, vectors):
        cid = chunk_id(video_id, chunk["index"])
        docs.append(
            {
                "courseId": ObjectId(course_id),
                "segmentId": cid,
                "chunkId": cid,
                "videoId": video_id,
                "startSec": chunk["start"],
                "endSec": chunk["end"],
                "text": chunk["text"],
                "corrections": [],
                "embedding": vector,
                "embeddingProvider": settings.embedding_provider,
                "embeddingModel": settings.stored_model_name,
                "embeddingDimension": settings.embedding_dimension,
                "embeddingTaskType": "RETRIEVAL_DOCUMENT",
                "embeddingInstructionVersion": settings.instruction_version,
                "normalizationVersion": settings.normalization_version,
                "embeddingContractVersion": settings.contract_version,
                "generationVersion": settings.generation_version,
                "embeddingSchemaVersion": "segment_v2",
                "updatedAt": now,
            }
        )
    return docs


def upload_segments(video_id: str, course_id: str, title: str, chunks: list[dict], settings: Settings) -> int:
    from pymongo import MongoClient, UpdateOne

    if not settings.mongodb_uri:
        raise RuntimeError("MONGODB_URI is not set")
    vectors = embed_documents([c["text"] for c in chunks], title, settings)
    docs = segment_documents(video_id, course_id, chunks, vectors, settings)
    client = MongoClient(settings.mongodb_uri, serverSelectionTimeoutMS=15000)
    try:
        db = client[settings.mongodb_db_name]
        collection = db[settings.segment_collection]
        if docs:
            collection.bulk_write(
                [
                    UpdateOne(
                        {"chunkId": d["chunkId"]},
                        {"$set": d, "$setOnInsert": {"createdAt": d["updatedAt"]}},
                        upsert=True,
                    )
                    for d in docs
                ],
                ordered=False,
            )
        keep = [d["chunkId"] for d in docs]
        collection.delete_many({"videoId": video_id, "chunkId": {"$nin": keep}})
        if settings.hierarchical_indexing and docs:
            _upload_parents(db, video_id, course_id, title, docs, settings)
        return len(docs)
    finally:
        client.close()


def _upload_parents(db, video_id: str, course_id: str, title: str, docs: list[dict], settings: Settings) -> None:
    """Groups consecutive chunks into parent passages for two-stage retrieval."""
    from bson import ObjectId

    size = max(2, settings.parent_group_size)
    groups = [docs[i : i + size] for i in range(0, len(docs), size)]
    texts = ["".join(d["text"] for d in group) for group in groups]
    vectors = embed_documents(texts, title, settings)
    now = datetime.now(timezone.utc)
    collection = db[settings.parent_collection]
    collection.update_many({"videoId": video_id}, {"$set": {"isActive": False}})
    for order, (group, text, vector) in enumerate(zip(groups, texts, vectors)):
        parent_id = f"{video_id}_p{order + 1:03d}_{settings.generation_version}"
        collection.update_one(
            {"parentId": parent_id},
            {
                "$set": {
                    "parentId": parent_id,
                    "videoId": video_id,
                    "courseId": ObjectId(course_id),
                    "hierarchyLevel": 1,
                    "documentType": "parent_chunk",
                    "startSec": group[0]["startSec"],
                    "endSec": group[-1]["endSec"],
                    "text": text,
                    "childChunkIds": [d["chunkId"] for d in group],
                    "childCount": len(group),
                    "order": order,
                    "embedding": vector,
                    "embeddingProvider": settings.embedding_provider,
                    "embeddingModel": settings.stored_model_name,
                    "embeddingDimension": settings.embedding_dimension,
                    "embeddingContractVersion": settings.contract_version,
                    "generationVersion": settings.generation_version,
                    "isActive": True,
                    "updatedAt": now,
                },
                "$setOnInsert": {"createdAt": now},
            },
            upsert=True,
        )
    collection.delete_many({"videoId": video_id, "isActive": False})
