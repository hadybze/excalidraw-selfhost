import { syncInvalidIndices } from "@excalidraw/element";
import { encryptData } from "@excalidraw/excalidraw/data/encryption";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { act, render, waitFor } from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import ExcalidrawApp from "../App";
import { SYNC_FULL_SCENE_INTERVAL_MS, WS_SUBTYPES } from "../app_constants";

const { h } = window;

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: any[]) => void>>();
  const socket = {
    id: "socket",
    close: () => {},
    on: (event: string, handler: (...args: any[]) => void) => {
      if (!handlers.has(event)) {
        handlers.set(event, new Set());
      }
      handlers.get(event)!.add(handler);
    },
    once: () => {},
    off: (event: string) => {
      handlers.delete(event);
    },
    emit: () => {},
  };
  return {
    socket,
    handlers,
    trigger: (event: string, ...args: unknown[]) =>
      handlers.get(event)?.forEach((handler) => handler(...args)),
    // what the room has saved
    stored: { elements: null as readonly unknown[] | null },
    loadFromHttpStorage: vi.fn(),
    saveToHttpStorage: vi.fn(),
  };
});

vi.mock("../../excalidraw-app/data/httpStorage.ts", () => ({
  loadFromHttpStorage: mocks.loadFromHttpStorage,
  saveToHttpStorage: mocks.saveToHttpStorage,
  isSavedToHttpStorage: () => true,
  loadFilesFromHttpStorage: async () => ({ loadedFiles: [], erroredFiles: [] }),
  saveFilesToHttpStorage: async () => ({
    savedFiles: new Map(),
    erroredFiles: new Map(),
  }),
}));

vi.mock("socket.io-client", () => ({ default: () => mocks.socket }));

// a valid AES-GCM key, scene updates are encrypted with it
const ROOM = { roomId: "room", roomKey: "sTdLvMC_M3V8_vGa3UVRDg" };

const rectangle = (id: string) =>
  API.createElement({ type: "rectangle", id, width: 100, height: 100 });

const sceneIds = () =>
  h.elements
    .filter((element) => !element.isDeleted)
    .map((element) => element.id)
    .sort();

/** lets pending promises (storage loads) settle */
const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

describe("collaboration after a reconnect", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.stored.elements = null;
    mocks.loadFromHttpStorage.mockReset();
    mocks.loadFromHttpStorage.mockImplementation(
      async () => mocks.stored.elements,
    );
    mocks.saveToHttpStorage.mockReset();
    mocks.saveToHttpStorage.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("catches up from storage, keeping what changed locally", async () => {
    await render(<ExcalidrawApp />);

    act(() => {
      window.collab.startCollaboration(ROOM);
    });
    await waitFor(() => {
      expect(mocks.handlers.has("first-in-room")).toBe(true);
    });

    // first connection: the room is set up the usual way
    await act(async () => {
      mocks.trigger("connect");
    });
    expect(mocks.loadFromHttpStorage).not.toHaveBeenCalled();

    await act(async () => {
      mocks.trigger("first-in-room");
    });
    await waitFor(() => {
      expect(window.collab.portal.socketInitialized).toBe(true);
    });
    expect(mocks.loadFromHttpStorage).toHaveBeenCalledTimes(1);

    // drawn here while disconnected
    const [local] = syncInvalidIndices([rectangle("local")]);
    API.updateScene({ elements: [local] });

    // saved by collaborators meanwhile
    const [, saved] = syncInvalidIndices([local, rectangle("saved")]);
    mocks.stored.elements = [saved];

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    await act(async () => {
      mocks.trigger("connect");
    });
    await flush();

    expect(mocks.loadFromHttpStorage).toHaveBeenCalledTimes(2);
    expect(sceneIds()).toEqual(["local", "saved"]);

    // collaborators save in batches: what they did right before the
    // reconnect reaches storage up to one save interval later
    const [, , late] = syncInvalidIndices([local, saved, rectangle("late")]);
    mocks.stored.elements = [saved, late];

    await act(() =>
      vi.advanceTimersByTimeAsync(SYNC_FULL_SCENE_INTERVAL_MS + 5000),
    );
    await flush();

    expect(mocks.loadFromHttpStorage).toHaveBeenCalledTimes(3);
    expect(sceneIds()).toEqual(["late", "local", "saved"]);

    // what was drawn while disconnected is saved
    const savedElements = mocks.saveToHttpStorage.mock.calls.flatMap(
      ([, elements]) => elements.map((element: { id: string }) => element.id),
    );
    expect(savedElements).toContain("local");
  });

  it("keeps the scene when everyone else has left meanwhile", async () => {
    await render(<ExcalidrawApp />);

    act(() => {
      window.collab.startCollaboration(ROOM);
    });
    await waitFor(() => {
      expect(mocks.handlers.has("first-in-room")).toBe(true);
    });

    // joined a room with someone in it: they send the scene, and the server
    // doesn't say `first-in-room`
    const [theirs] = syncInvalidIndices([rectangle("theirs")]);
    const { encryptedBuffer, iv } = await encryptData(
      ROOM.roomKey,
      JSON.stringify({
        type: WS_SUBTYPES.INIT,
        payload: { elements: [theirs] },
      }),
    );
    await act(async () => {
      mocks.trigger("client-broadcast", encryptedBuffer, iv);
    });
    await waitFor(() => {
      expect(sceneIds()).toEqual(["theirs"]);
    });
    expect(window.collab.portal.socketInitialized).toBe(true);

    // drawn here while disconnected
    const [, local] = syncInvalidIndices([...h.elements, rectangle("local")]);
    API.updateScene({ elements: [...h.elements, local] });
    mocks.stored.elements = [theirs];

    // the server finds this client alone in the room when it comes back
    await act(async () => {
      mocks.trigger("connect");
      mocks.trigger("first-in-room");
    });
    await waitFor(() => {
      expect(mocks.loadFromHttpStorage).toHaveBeenCalled();
    });
    await act(async () => {});

    expect(sceneIds()).toEqual(["local", "theirs"]);
  });

  it("doesn't read storage again after leaving the room", async () => {
    await render(<ExcalidrawApp />);

    act(() => {
      window.collab.startCollaboration(ROOM);
    });
    await waitFor(() => {
      expect(mocks.handlers.has("first-in-room")).toBe(true);
    });
    await act(async () => {
      mocks.trigger("first-in-room");
    });
    await waitFor(() => {
      expect(window.collab.portal.socketInitialized).toBe(true);
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    await act(async () => {
      mocks.trigger("connect");
    });
    await flush();
    expect(mocks.loadFromHttpStorage).toHaveBeenCalledTimes(2);

    await act(async () => {
      window.collab.stopCollaboration(false);
    });
    await act(() =>
      vi.advanceTimersByTimeAsync(SYNC_FULL_SCENE_INTERVAL_MS + 5000),
    );

    expect(mocks.loadFromHttpStorage).toHaveBeenCalledTimes(2);
  });
});
