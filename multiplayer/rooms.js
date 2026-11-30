export const roomStatusNames = {
  lobby: "等待開關",
  active: "練習進行中",
  paused: "教練暫停中",
  ended: "本場已結束",
};

export async function listMyRooms(client) {
  const { data, error } = await client
    .from("camp_rooms")
    .select("id,title,code,status,owner_id,created_at")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data;
}
