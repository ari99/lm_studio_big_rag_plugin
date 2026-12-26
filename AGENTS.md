
# Overview

big-rag is a RAG plugin for LM Studio. It recursively scans a user-selected data directory for supported file types and creates embeddings for them in a JSON-based vectorstore. It targets Node.js runtime version 20 and up.

README.md file provides detailed human-readable instructions for installing, testing and using the plugin, as well as configuration details. This file serves as the repo front page and must be kept up to date.
Additional .md files in project root provide further information.

# Project structure

- src/ingestion contains modules for directory scanning and file index management.
- src/parsers contain modules which convert different file types to text representations.
- src/vectorstore contains modules for managing the JSON-based vectorstore.
- src/rag handles retrieval in LM Studio chats.
- src/utils contains various utility modules.
- src/config.ts handles user configuration and settings for the plugin.

# Testing

The project includes test modules in "src/tests/". Tests do not generate sample data - they use test files in "/test-fixtures/". The workflow file ".github/workflows/ci.yml" runs these tests automatically on each push and pull request.
