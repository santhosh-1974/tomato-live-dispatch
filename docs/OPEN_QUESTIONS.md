# Open questions and assumptions
Check these against the official brief before coding.

1. **Tool names.** The submission rules say to keep tool names exactly, but the text we have lists none. Find them. Current names are placeholders.
2. **Request bodies** for create order, status and location are not specified. Assumed shapes are in API.md.
3. **Item prices** come from the client because the brief has no menu. Unsafe for a real product; say so in trade-offs.
4. **Replayed webhook.** Assumed: duplicate id gets 200 with no effect, stale timestamp gets 400.
5. **Accept a paid order.** Assumed: restaurant accepts, blocked until paid (not automatic).
6. **Cancellation rules** are our own design.
7. **Radius 5 km, speed 20 km/h** are assumptions.
8. **Admin test login.** Do not publish an admin password; share it through the submission form if possible.
9. **LLM provider** is not chosen. Set it through environment variables.
