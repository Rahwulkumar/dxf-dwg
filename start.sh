#!/bin/bash
echo "Starting DWG Cleaner..."
echo ""

# Backend
cd backend
uvicorn main:app --reload --port 8000 &
BACKEND_PID=$!
echo "✓ Backend running on http://localhost:8000 (PID: $BACKEND_PID)"

# Frontend
cd ../frontend
npm run dev &
FRONTEND_PID=$!
echo "✓ Frontend running on http://localhost:5173 (PID: $FRONTEND_PID)"

echo ""
echo "Open http://localhost:5173 in your browser"
echo "Press Ctrl+C to stop both servers"

wait
